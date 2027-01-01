import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  AlignLeft,
  Bell,
  CalendarDays,
  CircleAlert,
  Clock,
  MapPin,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { Calendar, CalendarEvent, EventEditScope, EventModalState } from '../types';
import {
  cx,
  dateKey,
  hexToRgba,
  timeToMinutes,
  uid,
} from '../lib/utils';

const REMINDER_OPTIONS: { value: number | null; label: string }[] = [
  { value: null, label: 'No Reminder' },
  { value: 0, label: 'At Start' },
  { value: 5, label: '5 Minutes Before' },
  { value: 15, label: '15 Minutes Before' },
  { value: 30, label: '30 Minutes Before' },
  { value: 60, label: '1 Hour Before' },
  { value: 120, label: '2 Hours Before' },
  { value: 1440, label: '1 Day Before' },
];

function reminderOptionLabel(minutes: number): string {
  if (minutes === 0) return 'At Start';
  if (minutes % 1440 === 0) {
    const days = minutes / 1440;
    return `${days} ${days === 1 ? 'Day' : 'Days'} Before`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} ${hours === 1 ? 'Hour' : 'Hours'} Before`;
  }
  return `${minutes} ${minutes === 1 ? 'Minute' : 'Minutes'} Before`;
}

interface EventModalProps {
  state: EventModalState;
  event?: CalendarEvent;
  calendars: Calendar[];
  defaultCalendarId: string;
  onClose: () => void;
  onSave: (event: CalendarEvent) => Promise<string | null> | string | null;
  onDelete: (eventId: string, scope: EventEditScope) => Promise<string | null> | string | null;
}

export function EventModal({
  state,
  event,
  calendars,
  defaultCalendarId,
  onClose,
  onSave,
  onDelete,
}: EventModalProps) {
  const isEdit = state.mode === 'edit' && Boolean(event);
  const isRecurring = Boolean(isEdit && event?.recurring);
  const fallbackCalendarId = defaultCalendarId || calendars[0]?.id || '';

  const [title, setTitle] = useState(event?.title ?? '');
  const [date, setDate] = useState(
    event?.date ?? (state.mode === 'create' ? state.date : dateKey(new Date())),
  );
  const [endDate, setEndDate] = useState(
    event?.endDate ?? event?.date ?? (state.mode === 'create' ? state.date : dateKey(new Date())),
  );
  const [scope, setScope] = useState<EventEditScope>('single');
  const [allDay, setAllDay] = useState(
    event?.allDay ?? (state.mode === 'create' ? Boolean(state.allDay) : false),
  );
  const [startTime, setStartTime] = useState(
    event?.startTime ||
      (state.mode === 'create' ? state.startTime || '09:00' : '09:00'),
  );
  const [endTime, setEndTime] = useState(
    event?.endTime || (state.mode === 'create' ? state.endTime || '10:00' : '10:00'),
  );
  const [calendarId, setCalendarId] = useState(
    event?.calendarId ?? fallbackCalendarId,
  );
  const [location, setLocation] = useState(event?.location ?? '');
  const [notes, setNotes] = useState(event?.notes ?? '');
  const [guestsText, setGuestsText] = useState((event?.guests ?? []).join(', '));
  const [reminderMinutes, setReminderMinutes] = useState<number | null>(
    event
      ? typeof event.reminderMinutes === 'number' && Number.isFinite(event.reminderMinutes)
        ? event.reminderMinutes
        : null
      : 15,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (keyboardEvent: KeyboardEvent) => {
      if (keyboardEvent.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, busy]);

  const requestClose = () => {
    if (!busy) onClose();
  };

  const selectedCalendar =
    calendars.find((calendar) => calendar.id === calendarId) ?? calendars[0];
  const accentColor = selectedCalendar?.color ?? '#F2643D';
  const reminderChoices = REMINDER_OPTIONS.some(
    (option) => option.value === reminderMinutes,
  )
    ? REMINDER_OPTIONS
    : [
        ...REMINDER_OPTIONS,
        ...(reminderMinutes === null
          ? []
          : [{ value: reminderMinutes, label: reminderOptionLabel(reminderMinutes) }]),
      ];

  const handleSubmit = async (formEvent: FormEvent) => {
    formEvent.preventDefault();
    if (busy) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError('Enter an event title.');
      titleRef.current?.focus();
      return;
    }
    if (!date) {
      setError('Choose an event date.');
      return;
    }
    if (allDay && (!endDate || endDate < date)) {
      setError('The last day must be on or after the start date.');
      return;
    }
    if (!allDay) {
      if (!startTime || !endTime) {
        setError('Add a start and end time, or turn on All Day.');
        return;
      }
      if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
        setError('The end time must be after the start time.');
        return;
      }
    }

    const chosenCalendarId = calendarId || fallbackCalendarId;
    if (!chosenCalendarId) {
      setError('Add a calendar first. Use + next to Calendars in the sidebar.');
      return;
    }

    const guests = guestsText
      .split(/[,;\n]+/)
      .map((guest) => guest.trim())
      .filter(Boolean);

    const nextEvent: CalendarEvent = {
      id: event?.id ?? uid('evt'),
      title: cleanTitle,
      date,
      ...(allDay ? { endDate: endDate || date } : {}),
      startTime: allDay ? '' : startTime,
      endTime: allDay ? '' : endTime,
      allDay,
      calendarId: chosenCalendarId,
      location: location.trim(),
      notes: notes.trim(),
      guests,
      reminderMinutes,
      ...(event?.recurring ? { recurring: true } : {}),
      ...(isRecurring ? { scope } : {}),
    };
    setBusy('save');
    try {
      const problem = await onSave(nextEvent);
      if (problem) {
        setError(problem);
        setBusy(null);
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The event could not be saved.');
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    if (!event || busy) return;
    setBusy('delete');
    try {
      const problem = await onDelete(event.id, scope);
      if (problem) {
        setError(problem);
        setBusy(null);
      }
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'The event could not be deleted.');
      setBusy(null);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(mouseEvent) => {
        if (mouseEvent.target === mouseEvent.currentTarget) requestClose();
      }}
    >
      <form
        className="modal-card event-modal"
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-modal-title"
      >
        <div className="event-modal-accent" style={{ backgroundColor: accentColor }} />
        <header className="modal-header">
          <div>
            <span className="modal-eyebrow">{isEdit ? 'Edit Event' : 'New Event'}</span>
            <h2 id="event-modal-title">
              {isEdit ? 'Event Details' : 'What Is Happening?'}
            </h2>
          </div>
          <button
            type="button"
            className="icon-button subtle"
            onClick={requestClose}
            disabled={Boolean(busy)}
            aria-label="Close event editor"
          >
            <X size={18} />
          </button>
        </header>

        <div className="event-modal-body">
          <label className="event-title-field">
            <span className="visually-hidden">Event Title</span>
            <input
              ref={titleRef}
              value={title}
              onChange={(changeEvent) => {
                setTitle(changeEvent.target.value);
                setError(null);
              }}
              placeholder="Add a title"
              maxLength={90}
              autoComplete="off"
            />
          </label>

          <div className="event-row event-row-split">
            <div className="field-group">
              <label htmlFor="event-date">
                <CalendarDays size={15} />
                Date
              </label>
              <input
                id="event-date"
                type="date"
                value={date}
                onChange={(changeEvent) => {
                  const nextDate = changeEvent.target.value;
                  setDate(nextDate);
                  if (allDay && nextDate && endDate < nextDate) setEndDate(nextDate);
                  setError(null);
                }}
              />
            </div>
            <div className="field-group all-day-group">
              <span className="field-label" id="all-day-label">
                <Clock size={15} />
                All Day
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={allDay}
                aria-labelledby="all-day-label"
                className={cx('switch', allDay && 'is-on')}
                onClick={() => {
                  const next = !allDay;
                  setAllDay(next);
                  if (next && date && endDate < date) setEndDate(date);
                  setError(null);
                }}
              >
                <span className="switch-knob" />
              </button>
            </div>
          </div>

          {allDay && (
            <div className="field-group">
              <label htmlFor="event-end-date">
                <CalendarDays size={15} />
                Last Day
              </label>
              <input
                id="event-end-date"
                type="date"
                min={date || undefined}
                value={endDate || date}
                onChange={(changeEvent) => {
                  setEndDate(changeEvent.target.value);
                  setError(null);
                }}
              />
            </div>
          )}

          {isRecurring && (
            <div className="field-group event-scope-group">
              <span className="field-label">Apply Changes To</span>
              <div className="scope-pills" role="radiogroup" aria-label="Apply Changes To">
                <button
                  type="button"
                  role="radio"
                  aria-checked={scope === 'single'}
                  className={cx('scope-pill', scope === 'single' && 'is-selected')}
                  onClick={() => {
                    setScope('single');
                    setError(null);
                  }}
                >
                  This Event
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={scope === 'series'}
                  className={cx('scope-pill', scope === 'series' && 'is-selected')}
                  onClick={() => {
                    setScope('series');
                    setError(null);
                  }}
                >
                  All Events in Series
                </button>
              </div>
              <small className="field-hint">
                {scope === 'series'
                  ? 'Changes and deletes apply to every event in this repeating series.'
                  : event && (calendarId || fallbackCalendarId) !== event.calendarId
                    ? 'This event moves to another calendar and leaves its repeating series.'
                    : 'Changes and deletes apply to this event only.'}
              </small>
            </div>
          )}

          {!allDay && (
            <div className="event-row event-time-row">
              <div className="field-group">
                <label htmlFor="event-start">
                  <Clock size={15} />
                  Starts
                </label>
                <input
                  id="event-start"
                  type="time"
                  step={300}
                  value={startTime}
                  onChange={(changeEvent) => {
                    setStartTime(changeEvent.target.value);
                    setError(null);
                  }}
                />
              </div>
              <div className="field-group">
                <label htmlFor="event-end">
                  <Clock size={15} />
                  Ends
                </label>
                <input
                  id="event-end"
                  type="time"
                  step={300}
                  value={endTime}
                  onChange={(changeEvent) => {
                    setEndTime(changeEvent.target.value);
                    setError(null);
                  }}
                />
              </div>
            </div>
          )}

          <div className="field-group">
            <label htmlFor="event-reminder">
              <Bell size={15} />
              Reminder
            </label>
            <select
              id="event-reminder"
              value={reminderMinutes === null ? 'none' : String(reminderMinutes)}
              onChange={(changeEvent) => {
                const value = changeEvent.target.value;
                setReminderMinutes(value === 'none' ? null : Number(value));
                setError(null);
              }}
            >
              {reminderChoices.map((option) => (
                <option
                  key={option.value === null ? 'none' : String(option.value)}
                  value={option.value === null ? 'none' : String(option.value)}
                >
                  {option.label}
                </option>
              ))}
            </select>
            <small className="field-hint">
              {allDay
                ? 'All-day reminders use 09:00 on the day. Daymail shows a desktop notification while it is running.'
                : 'Daymail shows a desktop notification while it is running.'}
            </small>
          </div>

          <div className="field-group">
            <span className="field-label">
              <span
                className="field-color-dot"
                style={{ backgroundColor: accentColor }}
                aria-hidden="true"
              />
              Calendar
            </span>
            <div className="calendar-pills" role="group" aria-label="Calendar">
              {calendars.map((calendar) => {
                const selected = calendar.id === (calendarId || fallbackCalendarId);
                return (
                  <button
                    key={calendar.id}
                    type="button"
                    className={cx('calendar-pill', selected && 'is-selected')}
                    style={{
                      backgroundColor: selected ? hexToRgba(calendar.color, 0.11) : undefined,
                      borderColor: selected ? calendar.color : undefined,
                    }}
                    onClick={() => setCalendarId(calendar.id)}
                    aria-pressed={selected}
                  >
                    <i style={{ backgroundColor: calendar.color }} aria-hidden="true" />
                    {calendar.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="field-group">
            <label htmlFor="event-location">
              <MapPin size={15} />
              Location
            </label>
            <input
              id="event-location"
              value={location}
              onChange={(changeEvent) => setLocation(changeEvent.target.value)}
              placeholder="Add a place or video link"
              autoComplete="off"
            />
          </div>

          <div className="field-group">
            <label htmlFor="event-guests">
              <Users size={15} />
              Guests
            </label>
            <input
              id="event-guests"
              value={guestsText}
              onChange={(changeEvent) => setGuestsText(changeEvent.target.value)}
              placeholder="Names or emails, separated by commas"
              autoComplete="off"
            />
          </div>

          <div className="field-group">
            <label htmlFor="event-notes">
              <AlignLeft size={15} />
              Notes
            </label>
            <textarea
              id="event-notes"
              rows={3}
              value={notes}
              onChange={(changeEvent) => setNotes(changeEvent.target.value)}
              placeholder="Add an agenda, links, or anything useful…"
            />
          </div>

          {error && (
            <div className="form-error" role="alert">
              <CircleAlert size={15} />
              <span>{error}</span>
            </div>
          )}
        </div>

        <footer className="modal-footer">
          {isEdit && event ? (
            <button
              type="button"
              className="btn danger-ghost"
              onClick={handleDelete}
              disabled={Boolean(busy)}
            >
              <Trash2 size={15} />
              {busy === 'delete'
                ? 'Deleting…'
                : isRecurring && scope === 'series'
                  ? 'Delete Series'
                  : isRecurring
                    ? 'Delete This Event'
                    : 'Delete'}
            </button>
          ) : (
            <span />
          )}
          <div className="modal-footer-right">
            <button type="button" className="btn ghost" onClick={requestClose} disabled={Boolean(busy)}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={Boolean(busy)}>
              {busy === 'save' ? 'Saving…' : isEdit ? 'Save Changes' : 'Create Event'}
            </button>
          </div>
        </footer>
      </form>
    </div>
  );
}
