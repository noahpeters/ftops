// Standalone SQLite integration verification using the same SQL and a minimal D1 adapter.
// Requires Node 22.13+; this does not replace testing in the Cloudflare D1 runtime.
// npm ci first, then node scripts/verify-quo-sms.cjs.
// FTOPS_TOOL_MODULE_ROOT can point at an existing tool installation for an offline runner.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createRequire } = require('node:module');
const toolRequire = process.env.FTOPS_TOOL_MODULE_ROOT
  ? createRequire(path.join(process.env.FTOPS_TOOL_MODULE_ROOT, 'package.json')) : require;
const { buildSync } = toolRequire('esbuild');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ftops-sms-'));
const bundle = path.join(dir, 'sms.cjs');
buildSync({stdin:{contents:`export * from './apps/api/src/services/quoSms'; export * from './apps/api/src/routes/quoSms'; export {encryptSecrets} from './apps/api/src/lib/crypto/secrets'; export {syncQuoIntegrationConversations} from './apps/api/src/services/quoConversationSync';`,resolveDir:root,loader:'ts'},bundle:true,platform:'node',format:'cjs',outfile:bundle});
const { ingestSms, validateSmsMapping, handleSmsMappings, handleCustomerSms, processQuoSmsWebhook, encryptSecrets, syncQuoIntegrationConversations } = require(bundle);
const sqlite = new DatabaseSync(':memory:');
sqlite.exec('PRAGMA foreign_keys=ON');
const database = {
  prepare(sql) {
    const statement=sqlite.prepare(sql);
    function bound(values) {return {
      bind(...next) {return bound(next);},
      async run() {const result=statement.run(...values);return {meta:{changes:Number(result.changes)}};},
      async first() {return statement.get(...values) || null;},
      async all() {return {results:statement.all(...values)};}
    };}
    return bound([]);
  },
  async batch(statements) {sqlite.exec('BEGIN');try {const results=[];for(const statement of statements) results.push(await statement.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}
};
const now = '2026-12-04T12:00:00.000Z';
const actor = {email:'one@example.test',isSystemAdmin:false,workspaceIds:['default'],workspaceAdminIds:['default']};
const mapping={workspace_id:'default',user_id:'u1',integration_id:'i1',quo_user_id:'US1',phone_number_id:'PN1'};
function request(method,body,origin='http://localhost:5173') {return new Request('http://localhost:8787/customers/c1/sms',{method,headers:{Origin:origin,'Content-Type':'application/json'},...(body ? {body:JSON.stringify(body)}:{})});}
let db;let env;let sent=0;let fail=false;let member=true;let mismatch=false;let workspaceMember=true;let restricted=false;
const message={id:'AC1',direction:'outgoing',from:'+14155550000',to:['+14155550123'],userId:'US1',phoneNumberId:'PN1',conversationId:'CN1',text:'Hello customer',status:'queued',createdAt:now};
const originalFetch=global.fetch;
(async()=>{
  db=database;
  for(const file of fs.readdirSync(path.join(root,'apps/api/migrations')).filter(f=>f.endsWith('.sql')).sort()) {
    const sql=fs.readFileSync(path.join(root,'apps/api/migrations',file),'utf8').split('\n').map(l=>l.replace(/--.*$/,'')).join('\n');
    for(const statement of sql.match(/\s*CREATE\s+TRIGGER\b[\s\S]*?END\s*;|[^;]+;/gi) || []) await db.prepare(statement).run();
  }
  env={DB:db,INTEGRATIONS_MASTER_KEY:'0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',INTEGRATIONS_KEY_ID:'v1'};
  await db.prepare("INSERT INTO workspaces(id,name,created_at,updated_at) VALUES ('other','Other',?,?)").bind(now,now).run();
  for(const [wid,cid,contact] of [['default','c1','ct1'],['other','c2','ct2']]) {
    await db.prepare("INSERT INTO users(workspace_id,user_id,name,email) VALUES (?,'u1','One','one@example.test')").bind(wid).run();
    await db.prepare("INSERT INTO customers(id,workspace_id,display_name,customer_type,status,created_at,updated_at) VALUES (?,?,'Customer','person','active',?,?)").bind(cid,wid,now,now).run();
    await db.prepare("INSERT INTO contacts(id,workspace_id,customer_id,display_name,phone,status,created_at,updated_at) VALUES (?,?,?,'Contact','+14155550123','active',?,?)").bind(contact,wid,cid,now,now).run();
    const secret=await encryptSecrets(env,JSON.stringify({apiKey:'test-only'}));
    await db.prepare("INSERT INTO integrations(id,workspace_id,provider,environment,external_account_id,secrets_key_id,secrets_ciphertext,is_active,created_at,updated_at) VALUES (?,?,'quo','production',?,?,?,1,?,?)").bind(wid==='default'?'i1':'i2',wid,wid,secret.keyId,secret.ciphertext,now,now).run();
  }
  global.fetch=async(url,init)=>{
    if(new URL(url).pathname.endsWith('/users')) {
      const token=new URL(url).searchParams.get('pageToken');
      return Response.json({data:token ? (workspaceMember?[{id:'US1'}]:[]) : [{id:'US-other'}],nextPageToken:token?null:'second',totalItems:0});
    }
    if(String(url).endsWith('/phone-numbers')) return Response.json({data:[{id:'PN1',number:'+14155550000',users:member?[{id:'US1'}]:[],restrictions:{messaging:{US:restricted?'restricted':'unrestricted',CA:'unrestricted',Intl:'unrestricted'}}}]});
    assert.equal(String(url),'https://api.quo.com/v1/messages');sent++;
    assert.deepEqual(JSON.parse(init.body),{content:'Hello customer',from:'PN1',to:['+14155550123'],userId:'US1'});
    if(fail) return new Response('failed',{status:403});
    return Response.json({data:{...message,id:`AC${sent}`,...(mismatch?{userId:'US-other'}:{})}},{status:202});
  };
  const mapUrl=new URL('http://localhost:8787/integrations/quo-sms-mappings?workspaceId=default');
  const mapBody={userId:'u1',integrationId:'i1',quoUserId:'US1',phoneNumberId:'PN1'};
  assert.equal((await handleSmsMappings(request('PUT',mapBody),env,{...actor,workspaceAdminIds:[]},mapUrl)).status,403);
  assert.equal((await handleSmsMappings(request('PUT',mapBody,'https://untrusted.test'),env,actor,mapUrl)).status,403);
  await assert.rejects(()=>validateSmsMapping(env,{...mapping,integration_id:'i2'}),/unavailable/);
  member=false;
  assert.equal((await handleSmsMappings(request('PUT',mapBody),env,actor,mapUrl)).status,400);
  member=true;
  workspaceMember=false;await assert.rejects(()=>validateSmsMapping(env,mapping),/unauthorized/);workspaceMember=true;
  assert.equal((await handleSmsMappings(request('PUT',mapBody),env,actor,mapUrl)).status,200);
  assert.equal((await handleSmsMappings(request('PUT',{...mapBody,phoneNumberId:'PN1'}),env,actor,mapUrl)).status,200);
  assert.equal((await db.prepare('SELECT COUNT(*) count FROM quo_sms_mappings').first()).count,1);
  const sendBody={contactId:'ct1',content:'Hello customer',requestId:'request_000000001'};
  const send=(body=sendBody)=>handleCustomerSms(request('POST',body),env,actor,'default','c1');
  assert.equal((await send()).status,400);assert.equal(sent,0);
  assert.equal((await handleCustomerSms(request('PUT',{contactId:'ct2',status:'consented',evidence:'permission'}),env,actor,'default','c1')).status,400);
  assert.equal((await handleCustomerSms(request('PUT',{contactId:'ct1',status:'consented',evidence:'Customer requested SMS today'}),env,actor,'default','c1')).status,200);
  member=false;assert.equal((await send()).status,400);assert.equal(sent,0);member=true;
  assert.equal((await send({...sendBody,from:'PN-generic'})).status,400);
  restricted=true;assert.equal((await send()).status,400);assert.equal(sent,0);restricted=false;
  assert.equal((await send()).status,202);assert.equal(sent,1);
  assert.equal((await send()).status,200);assert.equal(sent,1);
  assert.equal((await send({...sendBody,content:'changed'})).status,409);
  const webhook={workspaceId:'default',integrationId:'i1',body:{type:'message.delivered',data:{object:{...message,status:'delivered',updatedAt:'2026-12-04T12:01:00Z'}}}};
  await Promise.all([processQuoSmsWebhook(env,webhook),processQuoSmsWebhook(env,webhook),ingestSms(env,'default','i1',message)]);
  await ingestSms(env,'default','i1',message);
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM customer_activities WHERE customer_id='c1'").first()).count,1);
  const stored=await db.prepare("SELECT * FROM quo_sms_messages WHERE integration_id='i1'").first();
  assert.equal(stored.status,'delivered');assert.equal(stored.sender,message.from);assert.equal(stored.recipients_json,JSON.stringify(message.to));assert.equal(stored.message_created_at,now);assert.equal(stored.quo_user_id,'US1');
  // Same provider ID and same external phone in a different tenant remain independent.
  await ingestSms(env,'other','i2',{...message,status:'sent'});
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM customer_activities WHERE customer_id='c2'").first()).count,1);
  await assert.rejects(()=>ingestSms(env,'other','i2',{...message,id:'bad'},'c1'),/workspace_invalid/);
  await assert.rejects(()=>ingestSms(env,'other','i1',{...message,id:'bad-integration'}),/integration_invalid/);
  assert.equal((await handleCustomerSms(request('GET'),env,actor,'other','c2')).status,403);
  assert.equal((await handleCustomerSms(request('GET'),env,actor,'default','c2')).status,400);
  await db.prepare("UPDATE integrations SET is_active=0 WHERE id='i1'").run();
  assert.equal((await send({...sendBody,requestId:'request_disabled01'})).status,400);assert.equal(sent,1);
  await db.prepare("UPDATE integrations SET is_active=1 WHERE id='i1'").run();
  await assert.rejects(()=>validateSmsMapping(env,{...mapping,phone_number_id:''}),/mapping_invalid/);
  // An unknown or ambiguous external phone must never attach to an arbitrary customer.
  await db.prepare("INSERT INTO customers(id,workspace_id,display_name,customer_type,status,created_at,updated_at) VALUES ('ambiguous','default','Ambiguous','person','active',?,?)").bind(now,now).run();
  await db.prepare("INSERT INTO contacts(id,workspace_id,customer_id,display_name,phone,status,created_at,updated_at) VALUES ('ambiguous-contact','default','ambiguous','Ambiguous','+14155550123','active',?,?)").bind(now,now).run();
  await ingestSms(env,'default','i1',{...message,id:'ambiguous-message'});
  await ingestSms(env,'default','i1',{...message,id:'unknown-message',to:['+14155550999']});
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM customer_activities WHERE external_entity_id IN ('ambiguous-message','unknown-message')").first()).count,0);
  await db.prepare("DELETE FROM contacts WHERE id='ambiguous-contact'").run();
  await db.prepare("DELETE FROM customers WHERE id='ambiguous'").run();
  fail=true;
  assert.equal((await send({...sendBody,requestId:'request_failure_01'})).status,502);
  assert.equal((await send({...sendBody,requestId:'request_failure_01'})).status,409);assert.equal(sent,2);
  fail=false;mismatch=true;
  const result=await send({...sendBody,requestId:'request_mismatch_01'});
  assert.equal((await result.json()).warning,'quo_attribution_mismatch');mismatch=false;
  // Messages sent directly in Quo are imported by the existing scheduled reconciliation.
  global.fetch=async(url)=>{
    const pathname=new URL(url).pathname;
    if(pathname.endsWith('/conversations')) return Response.json({data:[{id:'CN1',phoneNumberId:'PN1',participants:['+14155550123']}]});
    if(pathname.endsWith('/calls')) return Response.json({data:[]});
    if(pathname.includes('/messages/')) return Response.json({data:{...message,id:decodeURIComponent(pathname.split('/').pop()),status:'failed',updatedAt:'2026-12-04T13:01:00Z'}});
    if(pathname.endsWith('/messages')) {
      const query=new URL(url).searchParams;
      assert.equal(query.get('phoneNumberId'),'PN1');assert.equal(query.get('participants'),'+14155550123');
      assert.ok(query.has('createdAfter'));assert.ok(query.has('createdBefore'));assert.equal(query.has('since'),false);assert.equal(query.has('userId'),false);
      return Response.json(query.has('pageToken') ? {data:[{...message,id:'page-two',status:'delivered'}],nextPageToken:null,totalItems:0} : {data:[{...message,id:'direct-quo',status:'sent'}],nextPageToken:'last-page',totalItems:0});
    }
    throw new Error('Unexpected '+pathname);
  };
  const integration=await db.prepare("SELECT * FROM integrations WHERE id='i1'").first();
  await syncQuoIntegrationConversations(env,integration,new Date('2026-12-04T13:00:00Z'));
  await syncQuoIntegrationConversations(env,integration,new Date('2026-12-04T13:00:00Z'));
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM customer_activities WHERE external_entity_id='direct-quo'").first()).count,1);
  assert.match((await db.prepare("SELECT body FROM customer_activities WHERE external_entity_id='direct-quo'").first()).body,/Status: failed/);
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM customer_activities WHERE external_entity_id='page-two'").first()).count,1);
  await processQuoSmsWebhook(env,{workspaceId:'default',integrationId:'i1',body:{type:'message.failed',data:{object:{...message,id:'direct-quo',status:'failed',updatedAt:'2026-12-04T13:01:00Z'}}}});
  assert.match((await db.prepare("SELECT body FROM customer_activities WHERE external_entity_id='direct-quo'").first()).body,/Status: failed/);
  const originalPrepare=db.prepare;
  let injectStop=true;
  db.prepare=function(sql) {
    if (injectStop && sql.startsWith('INSERT INTO sms_consent')) {
      injectStop=false;
      sqlite.exec("UPDATE sms_consent SET status='opted_out' WHERE workspace_id='default'");
    }
    return originalPrepare.call(db,sql);
  };
  assert.equal((await handleCustomerSms(request('PUT',{contactId:'ct1',status:'consented',evidence:'concurrent consent'}),env,actor,'default','c1')).status,400);
  db.prepare=originalPrepare;
  assert.equal((await db.prepare("SELECT status FROM sms_consent WHERE workspace_id='default'").first()).status,'opted_out');
  await processQuoSmsWebhook(env,{workspaceId:'default',integrationId:'i1',body:{type:'message.received',data:{object:{...message,id:'stop',from:message.to[0],to:[message.from],text:'STOP',direction:'incoming'}}}});
  assert.equal((await handleCustomerSms(request('PUT',{contactId:'ct1',status:'consented',evidence:'new box checked'}),env,actor,'default','c1')).status,400);
  const noNetwork=global.fetch;global.fetch=async()=>{throw new Error('must not send');};
  assert.equal((await send({...sendBody,requestId:'request_stopped_01'})).status,400);
  global.fetch=noNetwork;
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM sms_consent WHERE workspace_id='other'").first()).count,0);
  await db.prepare("DELETE FROM quo_sms_mappings WHERE workspace_id='default'").run();
  assert.equal((await send({...sendBody,requestId:'request_unmapped_1'})).status,400);
  console.log('PASS: migrations, mapping permissions/membership/uniqueness, consent, tenant isolation, explicit attribution, idempotent sends, failures, direct Quo sync, webhook echoes, delivery status and STOP suppression');
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{global.fetch=originalFetch;sqlite.close();fs.rmSync(dir,{recursive:true,force:true});});
