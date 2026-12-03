-- Explicit fulfilment work queue for approved shortage resupplies and replacements.
BEGIN;
CREATE TABLE support_fulfilment_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 support_case_id uuid NOT NULL UNIQUE REFERENCES support_cases(id),
 buyer_organization_id uuid NOT NULL REFERENCES organizations(id),
 producer_organization_id uuid NOT NULL REFERENCES organizations(id),
 order_id uuid NOT NULL REFERENCES orders(id),
 action_type text NOT NULL CHECK(action_type IN ('RESUPPLY','REPLACEMENT')),
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','IN_PROGRESS','COMPLETED','CANCELLED')),
 item_snapshot jsonb NOT NULL CHECK(jsonb_typeof(item_snapshot)='array'),
 completion_note text CHECK(completion_note IS NULL OR length(completion_note)<=2000),
 created_by uuid NOT NULL REFERENCES users(id),
 completed_by uuid REFERENCES users(id),
 completed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((status='COMPLETED' AND completed_at IS NOT NULL AND completed_by IS NOT NULL) OR status<>'COMPLETED')
);
CREATE INDEX support_fulfilment_producer_queue_idx ON support_fulfilment_actions(producer_organization_id,status,created_at DESC);
CREATE INDEX support_fulfilment_buyer_idx ON support_fulfilment_actions(buyer_organization_id,created_at DESC);
COMMIT;
