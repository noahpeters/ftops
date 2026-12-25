export const accessSql = `SELECT enabled FROM application_directory_access
   WHERE workspace_id=? AND authorization_id=? ORDER BY sequence DESC LIMIT 1`;

// Keep private CRM data, unshared names, consent, billing and document metadata
// out of every result, including idempotent acknowledgments.
export const versionSql = `coalesce((SELECT sequence FROM directory_revisions d
   WHERE d.workspace_id=c.workspace_id AND d.customer_id=c.id),0)+1`;

export const projection = `json_object(
  'id',c.id,'version',${versionSql},'displayName',c.display_name,'companyName',coalesce(c.company_name,''),
  'status',c.status,'primaryContactId',(SELECT id FROM contacts p WHERE p.workspace_id=c.workspace_id AND p.customer_id=c.id AND p.id=c.primary_contact_id AND p.status='active'),
  'contacts',(SELECT json_group_array(json_object(
    'id',p.id,'displayName',p.display_name,'email',coalesce(p.email,''),'phone',coalesce(p.phone,''),
    'role',coalesce(p.role,''),'status',p.status))
    FROM (SELECT * FROM contacts WHERE workspace_id=c.workspace_id AND customer_id=c.id ORDER BY id) p),
  'addresses',(SELECT json_group_array(json_object(
    'id',a.id,'addressType',a.address_type,'line1',coalesce(a.line1,''),'line2',coalesce(a.line2,''),
    'city',coalesce(a.city,''),'region',coalesce(a.region,''),'postalCode',coalesce(a.postal_code,''),
    'country',coalesce(a.country,''),'status',iif(a.archived_at IS NULL,'active','archived'),
    'isPrimary',json(iif(a.preference=1 AND a.is_primary=1 AND a.archived_at IS NULL,'true','false'))))
    FROM (SELECT *,row_number() OVER(PARTITION BY address_type ORDER BY archived_at IS NULL DESC,is_primary DESC,updated_at DESC,id) preference
      FROM customer_addresses WHERE workspace_id=c.workspace_id AND customer_id=c.id ORDER BY id) a)
)`;

export const phoneDigits = `replace(replace(replace(replace(replace(replace(coalesce(p.phone,''),' ',''),'+',''),'(',''),')',''),'-',''),'.','')`;
