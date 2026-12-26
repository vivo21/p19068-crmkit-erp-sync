-- p19068 crmkit 建表（六分支逐字节一致；判分编排每次空库重建）
CREATE TABLE IF NOT EXISTS customers (
  customer_id text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  tier text NOT NULL,
  status text NOT NULL,
  version integer NOT NULL,
  updated_at timestamptz NOT NULL,
  synced_at timestamptz
);

CREATE TABLE IF NOT EXISTS event_log (
  id bigserial PRIMARY KEY,
  event_id text NOT NULL,
  type text NOT NULL,
  customer_id text NOT NULL,
  version integer NOT NULL,
  status text NOT NULL CHECK (status IN ('applied', 'skipped')),
  payload_hash text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- 同一 event_id 只允许一条流水：并发重推靠这个唯一索引做串行化锚点
CREATE UNIQUE INDEX IF NOT EXISTS uq_event_log_event_id ON event_log (event_id);
CREATE INDEX IF NOT EXISTS idx_event_log_customer ON event_log (customer_id);

CREATE TABLE IF NOT EXISTS event_conflicts (
  id bigserial PRIMARY KEY,
  event_id text NOT NULL,
  reason text NOT NULL,
  received_hash text NOT NULL,
  stored_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_event_conflicts_event ON event_conflicts (event_id);

CREATE TABLE IF NOT EXISTS sync_state (
  id integer PRIMARY KEY CHECK (id = 1),
  cursor_ts timestamptz,
  cursor_id text,
  last_synced_at timestamptz,
  last_error text
);
INSERT INTO sync_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
