# Eight assignment cases

Generated with `npm run cases` against a fresh ten-visit schedule for each case. The first booking starts at 9 AM.

| # | Key | Reply | Result | Human | Reason |
|---|---|---|---|---|---|
| 1 | 7 | — | wrong_key | No | Invalid key. Hold the slot and repeat the menu. |
| 2 | none | — | no_answer | No | No answer. Hold the slot for a retry. |
| 3 | 1 | Actually, I will not be home | cancelled | No | Customer is unavailable. Latest reply overrides the key. Ali Malik takes the freed slot from the waitlist. |
| 4 | 3 | Come sometime after lunch, maybe | review | Yes | Time is unclear or outside our windows. Original slot held. |
| 5 | 3 | AC not cooling, near City Mall, 11 AM to 1 PM | review | Yes | All technicians are booked for 11 AM–1 PM. Original slot held. |
| 6 | 1 | There is a burning smell from the appliance | urgent | Yes | Possible safety hazard. Dispatch paused for urgent review. |
| 7 | 1 | How much will the repair cost? | review | Yes | No supported FAQ answer. A person must check the question. |
| 8 | 1 | Do not call me again | opted_out | Yes | Further calls blocked. Review the visit without calling. |
