"""Redraw the contribution graph in index.html. Reads the GraphQL calendar (JSON) from stdin."""
import json
import re
import sys
from datetime import date

LEVEL = {"NONE": 0, "FIRST_QUARTILE": 1, "SECOND_QUARTILE": 2, "THIRD_QUARTILE": 3, "FOURTH_QUARTILE": 4}


def ordinal(n):
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


calendar = json.load(sys.stdin)["data"]["user"]["contributionsCollection"]["contributionCalendar"]
weeks, total = calendar["weeks"], calendar["totalContributions"]
if len(weeks) < 50:
    sys.exit(f"only {len(weeks)} weeks came back, leaving the page alone")

labels, rects, month = [], [], None
for i, week in enumerate(weeks):
    first = date.fromisoformat(week["contributionDays"][0]["date"])
    if month is not None and first.month != month and i < len(weeks) - 1:  # no label cut off at the right edge
        labels.append(f'<text x="{i * 13}" y="9">{first:%b}</text>')
    month = first.month
    for d in week["contributionDays"]:
        day, n = date.fromisoformat(d["date"]), d["contributionCount"]
        what = f"{n} contribution{'' if n == 1 else 's'}" if n else "No contributions"
        rects.append(f'<rect class="l{LEVEL[d["contributionLevel"]]}" x="{i * 13}" y="{16 + d["weekday"] * 13}" '
                     f'width="10" height="10" rx="2"><title>{what} on {day:%B} {ordinal(day.day)}</title></rect>')

block = f'''<!-- graph:start -->
    <h2 id="gh-title">{total:,} contribution{'' if total == 1 else 's'} on <a href="https://github.com/nerrosha">GitHub</a> in the last year</h2>
    <div class="cal">
      <svg viewBox="0 0 {len(weeks) * 13 - 3} 104" role="img" aria-label="GitHub contribution graph for the last year">
        {"".join(labels)}
        {"".join(rects)}
      </svg>
    </div>
    <!-- graph:end -->'''

with open("index.html", encoding="utf-8") as f:
    page = f.read()
page, found = re.subn(r"<!-- graph:start -->.*?<!-- graph:end -->", lambda _: block, page, flags=re.S)
if found != 1:
    sys.exit("graph markers are missing from index.html")
with open("index.html", "w", encoding="utf-8") as f:
    f.write(page)
print(f"{total} contributions over {len(weeks)} weeks")
