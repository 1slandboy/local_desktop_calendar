# Test fixtures

## `repeat_dateutil.json`

Expected repeat dates generated once with [python-dateutil](https://dateutil.readthedocs.io/) `rrule`, checked by
`data::repeat::tests::matches_python_dateutil_fixture` (`cargo test`). The file is committed; tests and CI never run
Python or use the network.

```json
{
  "format": 1,
  "generator": "python-dateutil 2.9.0.post0",
  "cases": [
    {
      "name": "monthly on the 31st",
      "start": "2026-01-31",
      "freq": "monthly",
      "interval": 1,
      "weekdays": [],
      "until": null,
      "count": null,
      "from": "2026-01-01",
      "to": "2027-12-31",
      "expected": ["2026-01-31", "2026-03-31", "..."]
    }
  ]
}
```

| Field        | Meaning                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `format`     | Always `1`.                                                                                                                                      |
| `generator`  | Free text: the dateutil version used.                                                                                                            |
| `name`       | Unique, shown when a case fails.                                                                                                                 |
| `start`      | `YYYY-MM-DD`: `DTSTART` at midnight. It must match the rule (for weekly, its weekday is in `weekdays`).                                          |
| `freq`       | `daily`, `weekly`, `monthly` or `yearly`.                                                                                                        |
| `interval`   | 1 to 99.                                                                                                                                         |
| `weekdays`   | Weekly only: any of `SU MO TU WE TH FR SA`. Empty or missing: the start's weekday (dateutil's default). Must be empty for the other frequencies. |
| `until`      | `YYYY-MM-DD` (inclusive) or `null`.                                                                                                              |
| `count`      | 1 to 999 or `null`. Never both `until` and `count`.                                                                                              |
| `from`, `to` | `YYYY-MM-DD`: the window, both inclusive. Keep it within 1900-01-01 to 2199-12-31.                                                               |
| `expected`   | Every occurrence date in the window, ascending.                                                                                                  |

Each case is generated like this (weeks start on Sunday, `wkst=SU`; no `bymonthday` / `byyearday`, so monthly and
yearly rules use the start's day and month and skip months or years without that date):

```python
from datetime import datetime
from dateutil.rrule import rrule, DAILY, WEEKLY, MONTHLY, YEARLY, SU, MO, TU, WE, TH, FR, SA

d = lambda s: datetime.strptime(s, "%Y-%m-%d")
rule = rrule(
    {"daily": DAILY, "weekly": WEEKLY, "monthly": MONTHLY, "yearly": YEARLY}[case["freq"]],
    dtstart=d(case["start"]),
    interval=case["interval"],
    wkst=SU,
    byweekday=[{"SU": SU, "MO": MO, "TU": TU, "WE": WE, "TH": TH, "FR": FR, "SA": SA}[w]
               for w in case["weekdays"]] or None,
    until=d(case["until"]) if case["until"] else None,
    count=case["count"],
)
case["expected"] = [x.strftime("%Y-%m-%d") for x in rule.between(d(case["from"]), d(case["to"]), inc=True)]
```
