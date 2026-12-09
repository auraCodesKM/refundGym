#!/usr/bin/env bash
# Live, read-only progress of a benchmark run: per model done/pending, seconds per episode, ETA.
# Usage: scripts/watch_run.sh [run-id] [refresh-seconds]     (defaults: slm-10x, 60). Ctrl-C to stop.
set -u
RUN="${1:-slm-10x}"
EVERY="${2:-60}"
cd "$(dirname "$0")/.." || exit 1
DB="data/refundgym.sqlite"

while true; do
  clear
  echo "run $RUN · $(date '+%H:%M:%S') · refresh ${EVERY}s"
  if pgrep -f "run-id $RUN" >/dev/null; then echo "process: running"; else echo "process: not running"; fi
  echo
  sqlite3 -readonly "$DB" <<SQL
.mode column
.headers on
with a as (
  select i.agent, sum(i.status='done') done, count(*) total,
         sum(i.status='pending') pending, sum(i.status='harness_error') err,
         avg(json_extract(e.record,'\$.duration_ms'))/1000.0 avg_s
  from run_items i left join episodes e on e.id = i.episode_id
  where i.run_id = '$RUN' group by i.agent),
g as (select avg(avg_s) f from a where agent like 'ollama:%' and avg_s is not null),
r as (select *, pending * coalesce(avg_s, case when agent like 'scripted:%' then 0.01 else (select f from g) end) rem_s from a)
select replace(agent,'ollama:','') model, done, total, pending, err,
       round(avg_s,1) sec_per_ep, round(rem_s/60.0,1) eta_min,
       case when avg_s is null and pending > 0 and agent like 'ollama:%' then 'guess' else '' end note
from r
union all
select 'TOTAL', sum(done), sum(total), sum(pending), sum(err), null, round(sum(rem_s)/60.0,1),
       'finish ~' || strftime('%H:%M', 'now', 'localtime', '+' || cast(sum(rem_s) as int) || ' seconds')
from r;
SQL
  echo
  echo "eta = pending x measured sec/episode. 'guess' rows use the average of models already run."
  sleep "$EVERY"
done
