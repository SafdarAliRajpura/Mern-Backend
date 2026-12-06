# TurfX: update the existing Jira project (TX)

> **Already applied on 5 December 2026.** Steps 2, 3 and 4 below were done directly in Jira: TX-115 to TX-152 were created, story points were set on 87 tasks, 9 summaries were updated and 49 statuses were moved. **Do not import these CSV files again**, or every issue will be duplicated. Steps 1 (Story Points on the screen) and 5 (sprint tidy-up) are still open.

Built from Appendix D and section 7.1 of `PMDP_Doc_updated.docx` (status date 5 December 2026), compared with what is already in the **TurfX11 (TX)** project.

## What the project has now, and what changes

| Already in Jira | What the files do |
|---|---|
| TX-1 to TX-10: the 10 Phase 1 epics | Nothing. Names already match the doc. |
| TX-11 to TX-89: 79 sprint tasks in TurfX Sprint 1 to 13 | `TX_update_existing.csv` adds story points to 66 of them (the 13 QA sign-off tasks have none) and renames the Sprint 9 tasks to "Digital Match Pass & PDF Ticket". |
| TX-90 to TX-94: CR-01 to CR-05 | Nothing. |
| TX-95 to TX-106: UAT TC01 to TC12, all To Do | 11 of them passed on 5 Dec 2026 and move to Done (step 4). TC06 (TX-100) stays To Do: it needs Razorpay test keys. TC08 (TX-102) gets the doc's name. |
| TX-107 to TX-114: backlog | TX-107 (rotate credentials) gets the doc's wording and moves to In Progress. |
| Not in Jira yet | `TX_new_issues.csv` creates 38 issues: the 5 Phase 2 epics, their 21 tasks in TurfX Sprint 14 to 18 (128 points), UAT TC13 to TC23 (10 Done, TC23 To Do) and the backlog task to revoke the old Gmail app password. |

> **Do not import `TX_jira_import.csv`.** That file is for a brand-new, empty project. Importing it here would create 117 duplicate issues.

The new issues get the next free keys (TX-115 onwards), so their keys will not match the doc's TX-91 to TX-117. The summaries match, so they are easy to find.

## 1. Before you import

1. **Story Points on the Task screen.** The field exists but is not on the Task screen, so the import cannot fill it. Fix: **⚙ Settings → Issues → Custom fields → Story Points → ⋯ → Contexts and default value / Screens**, and add it to the TX screens (or open any task, **⚙ Configure** the fields, and add Story Points). Skip this if you do not want points; both imports still work without the Story Points column.
2. **Sprints 14 to 18.** The import creates any sprint it does not find, by name. Nothing to do.

## 2. Import the new issues

1. **⚙ Settings → System → External system import → CSV**. You need to be a Jira admin; on your own site you are.
2. Upload `TX_new_issues.csv`. Under **Advanced**: encoding **UTF-8**, delimiter **comma**.
3. Pick the existing project **TurfX11 (TX)**.
4. Date format: **`yyyy-MM-dd`**.
5. Map the fields:

| CSV column | Jira field |
|---|---|
| Issue ID | Issue ID |
| Issue Type | Issue Type |
| Summary | Summary |
| Epic Name | Epic Name (skip if it is not offered) |
| Parent | Parent (Parent ID) |
| Priority | Priority |
| Story Points | Story Points (skip if step 1 was skipped) |
| Sprint | Sprint |
| Status | Status |
| Due Date | Due date |
| Labels | Labels |
| Description | Description |

6. Tick **Map field value** for Status and Priority, and check that each maps to the same name (Done, In Progress, To Do; High, Medium, Low).
7. Run **Validate** first, then **Begin import**.

**Check:** 38 issues created. One of them, "Revoke the Gmail app password…", has Parent `TX-9` (an existing epic). If the importer does not link it, open it and set **Parent → TX-9** by hand.

## 3. Update the existing issues

1. Same importer. Upload `TX_update_existing.csv`, project **TX**.
2. Map **Issue Key → Issue Key**, Summary → Summary, Story Points → Story Points.
   - When Issue Key is mapped, Jira updates those issues instead of creating new ones. If the mapping screen offers no **Issue Key** field, stop: the import would create 82 duplicates. In that case, enter the story points by hand from the file (the summary changes are optional).
3. Validate, then import. **Check:** "82 issues updated, 0 created".

## 4. Move statuses with bulk change

Filters → **Search work items** → switch to **JQL** and run each query, then **⋯ → Bulk change all → Transition**:

| JQL | Move to |
|---|---|
| `project = TX AND key in (TX-95, TX-96, TX-97, TX-98, TX-99, TX-101, TX-102, TX-103, TX-104, TX-105, TX-106)` | Done |
| `project = TX AND key = TX-107` | In Progress |

Leave TX-100 (TC06) in To Do.

## 5. Tidy the sprints

On the **Backlog** page:

1. **Delete the empty "TX Sprint 1"** (⋯ on the sprint → Delete sprint). It has no issues; the real Sprint 1 is "TurfX Sprint 1".
2. **Complete the active "TurfX Sprint 2".** It was started with the wrong dates. Completing moves any issue not Done to the next sprint or the backlog; all its tasks should already be Done.
3. **Set the dates** of TurfX Sprint 1 to 18 from `TX_sprints.csv` (⋯ → Edit sprint: start date, end date, sprint goal).
4. **Optional, for velocity and burndown reports:** start each sprint with its dates and complete it, in order from Sprint 1 to Sprint 18. Jira records the real time you press Start and Complete, so the reports show today's date for every sprint; only the sprint dates you typed show the plan.

## 6. Final check

- Project total: 152 issues (114 before + 38 new): 15 epics and 137 tasks.
- Sprint points (with Story Points on): Sprint 1 = 35, Sprint 11 = 40, Sprint 14 = 29, Sprint 18 = 21 (Appendix D.4).
- UAT: TC01 to TC23 all present; only TC06 and TC23 To Do.
