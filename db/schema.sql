CREATE TABLE IF NOT EXISTS customers (
  id int PRIMARY KEY, name text NOT NULL, appliance text NOT NULL,
  do_not_call boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS technicians (id int PRIMARY KEY, name text NOT NULL);
CREATE TABLE IF NOT EXISTS visits (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id int REFERENCES customers NOT NULL,
  day date NOT NULL, status text NOT NULL DEFAULT 'pending',
  reason text NOT NULL DEFAULT 'Awaiting customer response.',
  UNIQUE (day,customer_id)
);
CREATE TABLE IF NOT EXISTS schedule (
  visit_id int PRIMARY KEY REFERENCES visits,
  day date NOT NULL, technician_id int REFERENCES technicians NOT NULL,
  slot int NOT NULL CHECK (slot BETWEEN 0 AND 3),
  UNIQUE(day, technician_id, slot)
);
CREATE TABLE IF NOT EXISTS waiting_list (
  day date NOT NULL, customer_id int NOT NULL REFERENCES customers,
  position int NOT NULL, taken boolean NOT NULL DEFAULT false,
  PRIMARY KEY(day, customer_id), UNIQUE(day, position)
);
CREATE TABLE IF NOT EXISTS call_responses (
  id uuid PRIMARY KEY, visit_id int NOT NULL REFERENCES visits,
  created_at timestamptz NOT NULL DEFAULT now(), keypress text NOT NULL,
  reply text NOT NULL, outcome text NOT NULL, reason text NOT NULL
);
-- Retryable document writes across the two stores.
CREATE TABLE IF NOT EXISTS outbox (
  id uuid PRIMARY KEY REFERENCES call_responses, payload jsonb NOT NULL
);
