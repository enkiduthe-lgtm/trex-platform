CREATE INDEX dealer_share_month ON dealer_share_snapshots(recorded_at);
CREATE INDEX dealer_share_members ON dealer_share_snapshots USING gin(lines jsonb_path_ops);
