// Transport/parser seam for the dependency-free routing regression check.
// The real MIME parser remains covered by the API integration suite.
const { createHash } = require('node:crypto');
exports.uploadStreamToR2 = async (bucket, key, raw) => {
  const bytes = Buffer.from(await new Response(raw).arrayBuffer());
  await bucket.put(key, bytes);
  return { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
};
exports.parseEmailFromR2 = async (bucket, key) => {
  const bytes = await (await bucket.get(key)).arrayBuffer();
  const raw = Buffer.from(bytes).toString();
  const [head, ...body] = raw.split('\r\n\r\n');
  const headers = new Map(head.split('\r\n').map(line => {
    const colon = line.indexOf(':');
    return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
  }));
  return { headers, messageId: headers.get('message-id'), subject: headers.get('subject'),
    date: null, text: body.join('\r\n\r\n'), html: '', attachments: [], nestedEmails: [] };
};
