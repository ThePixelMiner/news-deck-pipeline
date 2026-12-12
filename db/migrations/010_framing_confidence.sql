alter table framings add column if not exists confidence text check (confidence in ('high','medium','low'));
