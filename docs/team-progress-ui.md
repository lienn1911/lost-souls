# Team Progress design notes

## Why this layout

Team Progress should answer three questions: what is due, who is working on it, and what still needs attention. It is not a second assignment screen.

- **Calendar View** defaults to the full month. Show up to two task previews per date, with gaps and blocked work first; open the date for the complete list. The project deadline always remains visible, even if the selected teammate has no tasks that day.
- **List View** keeps one shared heading row: task, owner, due date and progress. Select a teammate to see their assigned and shared work. Use Everyone to clear the filter. The filter and calendar position are preserved when you go back from a task.
- **AI review** leads with the missing item or next step when one exists. User-set task status is separate from AI advice. An actual AI percentage is shown only when the report tracking response provides one; task status bars are not AI percentages. Google Docs remains a secondary connection control; saving a written update does not require connecting it.
- **Mobile** keeps all dates visible. Dates with tasks show counts and tiny progress bars; tap for titles and details. A flag and a Project due legend reinforce the deadline color.

## References: visual examples and reading

- [Asana: project views](https://asana.com/inside-asana/manage-workflow-project-views) and [full-month example](https://assets.asana.biz/transform/78b5ac81-32cf-4df0-9d70-f1ef9384d583/Calendar-2048x1015?format=webp&io=transform%3Afill%2Cwidth%3A2560): use one scan surface; open details rather than filling the grid.
- [Trello: Workspace Calendar](https://support.atlassian.com/trello/docs/workspace-calendar-view/) and [Linear: display options](https://linear.app/docs/display-options): keep teammate filtering separate from the underlying calendar or list view.
- [Google Calendar: phone views](https://support.google.com/calendar/answer/6110849/?co=GENIE.Platform%3DAndroid): compact month with date drill-down.
- [Microsoft HAX: show why AI made a suggestion](https://www.microsoft.com/en-us/haxtoolkit/guideline/make-clear-why-the-system-did-what-it-did/) and [Excel example screenshot](https://www.microsoft.com/en-us/haxtoolkit/example/copilot-in-excel-g11-a-local-explanations/): put a meaningful explanation next to each finding.
- [GOV.UK task list](https://design-system.service.gov.uk/components/task-list/) and [WCAG: Use of Color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color): make status readable as text and distinguish the project deadline with a flag, not color alone.

## Validation

Local Edge test with synthetic project and sample users at 1440, 390, and 320 px. Checked month/deadline, owner and co-participant filtering, list toggle, date and task detail, Back focus, and overflow. AI result was simulated for the UI check. No production data or deployment changed.
