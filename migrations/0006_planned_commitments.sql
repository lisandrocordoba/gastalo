-- Gasti Personal v3.4 - Optional scheduled commitments inside planned items

CREATE TABLE IF NOT EXISTS planned_item_commitments (
  id TEXT PRIMARY KEY,
  planned_item_id TEXT NOT NULL REFERENCES planned_items(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'ARS' CHECK (currency IN ('ARS', 'USD', 'BRL')),
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  paid_transaction_id TEXT REFERENCES transactions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_planned_commitments_plan
  ON planned_item_commitments(planned_item_id, status, due_date);
