---
name: schedule
description: Create, inspect, change, pause, resume, and delete one-time and recurring automations.
---

# Automations

Use the `delion` command tool's schedule domain. Run `schedule_list` to inspect current tasks, the current UTC time, and the system time zone. Use the time zone the user specifies. If they omit one, use the system time zone.

Create or change a task only when the user's request authorizes that change. Ask for missing details if they affect when or where the task runs. Use a prompt that will make sense to the receiving chat at delivery time.

Use `schedule_create` to save an automation. Omit the target to use the current chat. For a new chat per run use `new`. For one new chat shared by later runs use `reused`. Set the project ID to null for a standalone chat.

Use the preset timing fields for common patterns. Supply a local start date and time, IANA time zone, interval, weekdays, and month day. Use interval 1, an empty weekdays array, and month day 1 when those fields do not apply. For custom recurrence, pass a DTSTART with TZID or UTC time and a single RRULE on the second line. Use COUNT=1 for one occurrence. The shortest interval is one minute.

Use `schedule_view` to read a task and its current revision before calling `schedule_edit`. Set enabled to false to pause, or true to resume. Use `schedule_remove` to delete a task after the user requests deletion.

After creating or changing a task, report its name, timing, delivery target, and next run. A delivery receipt confirms the prompt reached the chat. The app runs automations while its process is open, including when it is in the tray.
