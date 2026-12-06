-- Demo seed: findings and a few corrective actions for the Nile Food demo tenant on staging.
-- Not a migration and not part of any deploy: run by hand against staging when the demo data is wanted.
--   psql "$DATABASE_URL" -f scripts/seed-demo-findings.sql
--
-- What it does, in this order:
--   1. Derives findings from the answers that the form definition itself flags (private.derive_inspection_findings),
--      so the seeded data and the submit path agree on the rule.
--   2. Adds one finding per negative answer on the inspections that are already submitted, in review or approved,
--      with the priority rotating across the four badges (demo data; the submit path uses the author's weight).
--      "Negative" is read from the answers, not invented: a boolean answered with the side the author marked
--      negative, or a single choice whose authored label says the item failed. Drafts are left alone, because a
--      draft's findings belong to its inspector.
-- Corrective actions are not seeded here: they are created and moved through the API (api.action_create /
-- api.action_update), which is what the demo shows and what proves the permission model on both sides.
-- Nothing here changes a form definition, a permission or a membership. Re-running is safe: every insert is
-- guarded by "this finding is not already there" and every action by "this finding has no action yet".

do $seed$
declare
  t uuid := 'c9c55555-2c22-437d-b285-718f02e16ead';   -- Nile Food Industries, staging
  v_superadmin uuid;                                    -- أحمد سمير, the company superadmin
  insp record;
begin
  select m.user_id into v_superadmin
    from iam.memberships m where m.tenant_id = t and m.member_role = 'company_superadmin' and m.status = 'active' limit 1;
  if v_superadmin is null then
    raise exception 'seed needs one active company_superadmin in the tenant';
  end if;

  -- 1. flagged answers, through the same function the submit trigger calls, on the inspections that are past
  --    Draft: the submit trigger only ever fires on a submit, so a draft never has findings of its own.
  for insp in select i.id from hse.inspections i
       where i.tenant_id = t and i.status in ('submitted', 'in_review', 'approved') order by i.id loop
    perform private.derive_inspection_findings(t, insp.id, null);
  end loop;

  -- 2. negative answers on inspections that are past Draft
  insert into hse.findings(tenant_id, site_id, inspection_id, question_id, title, description, priority, created_by)
  select t, neg.site_id, neg.inspection_id, neg.qid,
         left(coalesce(nullif(neg.q->'title'->>'en', ''), neg.qid), 200),
         left(neg.label, 4000),
         -- Demo data: the priority rotates through the four badges so the list shows every one.
         -- A real submit uses private.finding_priority (the author's own weight), not this rotation.
         case (row_number() over (order by neg.inspection_id, neg.qid)) % 4
              when 0 then 'critical' when 1 then 'high' when 2 then 'medium' else 'low' end,
         neg.created_by
    from (
      select i.id inspection_id, i.site_id, i.inspector_membership_id, a->>'questionId' qid, a->'value' val, def.def,
             (select m.user_id from iam.memberships m where m.tenant_id = t and m.id = i.inspector_membership_id) created_by
        from hse.inspections i
        join hse.form_versions fv on fv.id = i.form_version_id
        cross join lateral (select fv.snapshot->'definition' as def) def
        cross join lateral jsonb_array_elements(coalesce(i.answers, '[]'::jsonb)) a
       where i.tenant_id = t and i.status in ('submitted', 'in_review', 'approved')
    ) raw
    cross join lateral (
      select raw.*, (select q from jsonb_array_elements(raw.def->'questions') q where q->>'id' = raw.qid limit 1) q
    ) qq
    cross join lateral (
      select qq.*,
             case when qq.q->>'type' = 'boolean'
                  then coalesce(nullif(qq.q->'config'->'noLabel'->>'en', ''), 'No')
                  else (select c->'label'->>'en' from jsonb_array_elements(coalesce(qq.q->'config'->'choices', '[]'::jsonb)) c
                         where c->>'id' = qq.val #>> '{}' limit 1)
             end as label
    ) neg
   where neg.q is not null
     and neg.label is not null
     and ((neg.q->>'type' = 'boolean' and neg.val = 'false' and neg.q->'config'->>'noMeaning' = 'negative')
       or (neg.q->>'type' = 'single_select' and exists (
             select 1 from jsonb_array_elements(coalesce(neg.q->'config'->'choices', '[]'::jsonb)) c
              where c->>'id' = neg.val #>> '{}'
                and c->'label'->>'en' ~* 'missing|expired|need|reject|fail|poor|damage|blocked|obstruct')))
     and not exists (
       select 1 from hse.findings x
        where x.tenant_id = t and x.inspection_id = neg.inspection_id
          and x.question_id = neg.qid and coalesce(x.description, '') = coalesce(left(neg.label, 4000), ''));

  perform set_config('request.jwt.claim.sub', '', true);
end $seed$;
