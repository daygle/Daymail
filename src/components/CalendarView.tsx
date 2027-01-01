import { useMemo } from 'react';
import {
  endOfWeek,
  isToday,
  startOfWeek,
} from 'date-fns';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Columns3,
  LayoutGrid,
  ListTodo,
  Settings,
  type LucideIcon,
} from 'lucide-react';
import type {
  Calendar,
  CalendarEvent,
  CalendarViewMode,
  DateFormat,
  TimeFormat,
} from '../types';
import { WEEK_OPTIONS } from '../lib/calendar';
import {
  cx,
  formatDate,
  formatDateShort,
  formatMonthYear,
  fromDateKey,
} from '../lib/utils';
import { AgendaView } from './AgendaView';
import { MonthView } from './MonthView';
import { WeekView } from './WeekView';

interface CalendarViewProps {
  calendarEnabled: boolean;
  onOpenAccount: () => void;
  calendars: Calendar[];
  events: CalendarEvent[];
  calendarDate: Date;
  selectedDate: string | null;
  mode: CalendarViewMode;
  onModeChange: (mode: CalendarViewMode) => void;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onOpenEvent: (id: string) => void;
  onCreateEvent: (date: string, startTime?: string, endTime?: string, allDay?: boolean) => void;
  onMoveEvent: (id: string, date: string) => void;
  onShowDateInAgenda: (key: string) => void;
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
}

const MODES: { id: CalendarViewMode; label: string; icon: LucideIcon }[] = [
  { id: 'month', label: 'Month', icon: LayoutGrid },
  { id: 'week', label: 'Week', icon: Columns3 },
  { id: 'agenda', label: 'Agenda', icon: ListTodo },
];

export function CalendarView({
  calendarEnabled,
  onOpenAccount,
  calendars,
  events,
  calendarDate,
  selectedDate,
  mode,
  onModeChange,
  onPrev,
  onNext,
  onToday,
  onOpenEvent,
  onCreateEvent,
  onMoveEvent,
  onShowDateInAgenda,
  dateFormat,
  timeFormat,
}: CalendarViewProps) {
  const title = useMemo(() => {
    if (mode === 'month') return formatMonthYear(calendarDate, dateFormat);
    if (mode === 'week') {
      const start = startOfWeek(calendarDate, WEEK_OPTIONS);
      const end = endOfWeek(calendarDate, WEEK_OPTIONS);
      if (start.getFullYear() !== end.getFullYear()) {
        return `${formatDate(start, dateFormat)} – ${formatDate(end, dateFormat)}`;
      }
      return `${formatDateShort(start, dateFormat)} – ${formatDate(end, dateFormat)}`;
    }
    if (selectedDate) {
      const selected = fromDateKey(selectedDate);
      if (!isToday(selected)) return formatDate(selected, dateFormat);
    }
    return 'Upcoming';
  }, [calendarDate, mode, selectedDate, dateFormat]);

  const showTodayButton =
    mode !== 'agenda' || Boolean(selectedDate && !isToday(fromDateKey(selectedDate)));

  if (!calendarEnabled) {
    return (
      <div className="calendar-view">
        <div className="calendar-disabled">
          <div className="calendar-disabled-icon" aria-hidden="true">
            <CalendarDays size={30} />
          </div>
          <h2>Calendar Is Not Connected</h2>
          <p>
            Add a CalDAV address in Account Settings to sync calendars and events with the
            server.
          </p>
          <button type="button" className="btn primary" onClick={onOpenAccount}>
            <Settings size={16} />
            Open Account Settings
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="calendar-view">
      <div className="calendar-toolbar">
        <div className="cal-title-block">
          <span className="cal-eyebrow">
            Calendar{mode === 'agenda' ? ' · Agenda' : ''}
          </span>
          <h1 className="cal-title">{title}</h1>
        </div>

        <div className="cal-toolbar-right">
          {mode !== 'agenda' && (
            <div className="cal-nav" aria-label="Calendar navigation">
              <button type="button" className="btn subtle today-btn" onClick={onToday}>
                Today
              </button>
              <button
                type="button"
                className="cal-nav-btn"
                onClick={onPrev}
                aria-label={`Previous ${mode === 'month' ? 'Month' : 'Week'}`}
                title={`Previous ${mode === 'month' ? 'Month' : 'Week'}`}
              >
                <ChevronLeft size={18} />
              </button>
              <button
                type="button"
                className="cal-nav-btn"
                onClick={onNext}
                aria-label={`Next ${mode === 'month' ? 'Month' : 'Week'}`}
                title={`Next ${mode === 'month' ? 'Month' : 'Week'}`}
              >
                <ChevronRight size={18} />
              </button>
            </div>
          )}
          {mode === 'agenda' && showTodayButton && (
            <button type="button" className="btn subtle today-btn" onClick={onToday}>
              Today
            </button>
          )}

          <div className="view-switch" role="tablist" aria-label="Calendar view">
            {MODES.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === item.id}
                  className={cx('view-switch-btn', mode === item.id && 'is-active')}
                  onClick={() => onModeChange(item.id)}
                >
                  <Icon size={15} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="calendar-body">
        {mode === 'month' && (
          <MonthView
            calendarDate={calendarDate}
            selectedDate={selectedDate}
            events={events}
            calendars={calendars}
            onOpenEvent={onOpenEvent}
            onCreateEvent={onCreateEvent}
            onMoveEvent={onMoveEvent}
            onShowDateInAgenda={onShowDateInAgenda}
            dateFormat={dateFormat}
            timeFormat={timeFormat}
          />
        )}
        {mode === 'week' && (
          <WeekView
            calendarDate={calendarDate}
            events={events}
            calendars={calendars}
            onOpenEvent={onOpenEvent}
            onCreateEvent={onCreateEvent}
            onShowDateInAgenda={onShowDateInAgenda}
            dateFormat={dateFormat}
            timeFormat={timeFormat}
          />
        )}
        {mode === 'agenda' && (
          <AgendaView
            events={events}
            calendars={calendars}
            selectedDate={selectedDate}
            onOpenEvent={onOpenEvent}
            onCreateEvent={onCreateEvent}
            dateFormat={dateFormat}
            timeFormat={timeFormat}
          />
        )}
      </div>
    </div>
  );
}
