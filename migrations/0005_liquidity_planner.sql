-- Gasti Personal v3.3 - Liquidity planner, direct transaction->plan link & Viajes category

CREATE TABLE IF NOT EXISTS planned_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
  amount REAL NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'ARS' CHECK (currency IN ('ARS', 'USD', 'BRL')),
  target_month TEXT NOT NULL,
  target_date TEXT,
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'completed')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_planned_items_status_month
  ON planned_items(status, target_month, target_date);

ALTER TABLE transactions ADD COLUMN planned_item_id TEXT REFERENCES planned_items(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_planned_item_id
  ON transactions(planned_item_id) WHERE planned_item_id IS NOT NULL;

INSERT OR IGNORE INTO categories (id, name, icon, type, color) VALUES
  ('viajes', 'Viajes / Vacaciones', '✈️', 'expense', '#38BDF8');
