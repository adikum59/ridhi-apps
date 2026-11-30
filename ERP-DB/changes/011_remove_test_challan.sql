-- ERP-DB change 011 · TAKE OUT THE BACKEND TEST CHALLAN                             written 30 Nov 2026 · run on live: ____
--
-- WHAT IT DOES
--   On 30 Nov the new backend was tested with one throwaway challan, TRFD-202611-005 (test numbering), on a made-up line
--   CLAUDE-TEST-301126-L1 that belongs to no order. This removes both, through the normal sync, as a delete.
--
-- UNDO: none needed (test data only).
-- RUN: Supabase -> SQL editor -> paste all -> Run. The last line prints PASS.

select core.sy_apply('pt_flowChallans/TRFD-202611-005', null, 'delete');
select core.sy_apply('pt_flowDemand/CLAUDE-TEST-301126-L1', null, 'delete');

select case when core.rt_value('pt_flowChallans/TRFD-202611-005') is null
             and core.rt_value('pt_flowDemand/CLAUDE-TEST-301126-L1') is null
            then 'PASS · test challan removed' else 'FAIL · tell Claude' end as result;
