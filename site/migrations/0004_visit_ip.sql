-- Visitor IP, kept 90 days, so the owner's own visits can be left out of the counts (owner request 2026-11-15).
-- ip: the raw address (cleared after 90 days). net: its network key (IPv4 whole, IPv6 /64), cleared with ip.
-- owner: 1 when the visit came from a network the owner marked as theirs; it outlives ip and net, so old owner visits stay out of the counts.
ALTER TABLE opens ADD COLUMN ip TEXT;
ALTER TABLE opens ADD COLUMN net TEXT;
ALTER TABLE opens ADD COLUMN owner INTEGER NOT NULL DEFAULT 0;
CREATE INDEX opens_net ON opens (net);
CREATE INDEX opens_ts ON opens (ts);

CREATE TABLE owner_nets (
  net TEXT PRIMARY KEY,
  label TEXT,
  added TEXT NOT NULL
);
