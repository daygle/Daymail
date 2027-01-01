import {
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { format, isToday } from 'date-fns';
import { MapPin } from 'lucide-react';
import type { Calendar, CalendarEvent, DateFormat, TimeFormat } from '../types';
import {
  eventDurationMinutes,
  getWeekDays,
  groupEventsByDate,
  layoutTimedEvents,
  weekHourRange,
} from '../lib/calendar';
import {
  clamp,
  compactTime,
  cx,
  dateKey,
  formatDate,
  formatDateShort,
  formatEventRange,
  formatHourLabel,
  hexToRgba,
  minutesToTime,
  timeToMinutes,
} from '../lib/utils';

interface WeekViewProps {
  calendarDate: Date;
  events: CalendarEvent[];
  calendars: Calendar[];
  onOpenEvent: (id: string) => void;
  onCreateEvent: (date: string, startTime?: string, endTime?: string, allDay?: boolean) => void;
  onShowDateInAgenda: (key: string) => void;
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
}

const HOUR_HEIGHT = 54;
const LAST_MINUTE = 23 * 60 + 59;

export function WeekView({
  calendarDate,
  events,
  calendars,
  onOpenEvent,
  onCreateEvent,
  onShowDateInAgenda,
  dateFormat,
  timeFormat,
}: WeekViewProps) {
  const days = useMemo(() => getWeekDays(calendarDate), [calendarDate]);
  const grouped = useMemo(
    () => groupEventsByDate(events, dateKey(days[0]), dateKey(days[days.length - 1])),
    [events, days],
  );
  const { startHour, endHour } = useMemo(
    () => weekHourRange([...grouped.values()].flat()),
    [grouped],
  );
  const calendarMap = useMemo(
    () => new Map(calendars.map((calendar) => [calendar.id, calendar])),
    [calendars],
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // Open near 8:00 also when the grid starts earlier.
    if (scrollRef.current) scrollRef.current.scrollTop = 46 + (7 - startHour) * HOUR_HEIGHT;
  }, [startHour]);

  const hourLabels = Array.from(
    { length: endHour - startHour },
    (_, index) => startHour + index,
  );

  const now = new Date();
  const todayIndex = days.findIndex((day) => isToday(day));
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const showNow =
    todayIndex >= 0 &&
    nowMinutes >= startHour * 60 &&
    nowMinutes <= endHour * 60;
  const nowTop = ((nowMinutes - startHour * 60) / 60) * HOUR_HEIGHT;

  const handleColumnClick = (event: MouseEvent<HTMLDivElement>, key: string) => {
    if ((event.target as HTMLElement).closest('.week-event')) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const y = event.clientY - rect.top;
    const rawMinutes = startHour * 60 + (y / HOUR_HEIGHT) * 60;
    const snapped = Math.floor(rawMinutes / 30) * 30;
    const start = clamp(snapped, startHour * 60, endHour * 60 - 30);
    const end = Math.min(start + 60, endHour * 60, LAST_MINUTE);
    onCreateEvent(key, minutesToTime(start), minutesToTime(end));
  };

  const handleEventKeyDown = (event: KeyboardEvent<HTMLDivElement>, id: string) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      onOpenEvent(id);
    }
  };

  return (
    <div className="calendar-card week-card">
      <div className="week-head-row">
        <div className="week-gutter-head" aria-hidden="true" />
        {days.map((day) => {
          const key = dateKey(day);
          const today = isToday(day);
          return (
            <div
              key={key}
              className={cx('week-day-head', today && 'is-today')}
            >
              <span className="week-day-name">{format(day, 'EEE')}</span>
              <button
                type="button"
                className={cx('week-day-num', today && 'is-today')}
                onClick={() => onShowDateInAgenda(key)}
                title={`View ${formatDateShort(day, dateFormat)} in Agenda`}
                aria-label={`${format(day, 'EEEE')}, ${formatDate(day, dateFormat)}${today ? ', today' : ''}. View in agenda.`}
              >
                {format(day, 'd')}
              </button>
            </div>
          );
        })}
      </div>

      <div className="week-allday">
        <div className="week-gutter-label">All Day</div>
        {days.map((day) => {
          const key = dateKey(day);
          const allDayEvents = (grouped.get(key) ?? []).filter((event) => event.allDay);
          const first = allDayEvents[0];
          const firstCalendar = first ? calendarMap.get(first.calendarId) : undefined;
          const firstColor = firstCalendar?.color ?? '#4F7DF3';
          return (
            <div
              key={key}
              className="week-allday-cell"
              onClick={(event) => {
                if ((event.target as HTMLElement).closest('.week-allday-chip, .week-allday-more')) {
                  return;
                }
                onCreateEvent(key, undefined, undefined, true);
              }}
              title={allDayEvents.length === 0 ? 'Click to add an all-day event' : undefined}
            >
              {first && (
                <button
                  type="button"
                  className="week-allday-chip"
                  style={{
                    backgroundColor: hexToRgba(firstColor, 0.14),
                    borderLeftColor: firstColor,
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenEvent(first.id);
                  }}
                  title={first.title}
                >
                  {first.title}
                </button>
              )}
              {allDayEvents.length > 1 && (
                <button
                  type="button"
                  className="week-allday-more"
                  onClick={(event) => {
                    event.stopPropagation();
                    onShowDateInAgenda(key);
                  }}
                  title={`View all ${allDayEvents.length} all-day events`}
                >
                  +{allDayEvents.length - 1}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="week-scroll" ref={scrollRef}>
        <div className="week-time-grid" style={{ height: (endHour - startHour) * HOUR_HEIGHT }}>
          <div className="week-hours" aria-hidden="true">
            {hourLabels.map((hour) => (
              <span
                key={hour}
                className={cx('week-hour-label', hour === startHour && 'is-first')}
                style={{ top: (hour - startHour) * HOUR_HEIGHT }}
              >
                {formatHourLabel(hour, timeFormat)}
              </span>
            ))}
          </div>

          <div className="week-columns">
            {days.map((day, index) => {
              const key = dateKey(day);
              const timedEvents = (grouped.get(key) ?? []).filter((event) => !event.allDay);
              const positioned = layoutTimedEvents(timedEvents);
              const today = isToday(day);

              return (
                <div
                  key={key}
                  className={cx('week-col', index >= 5 && 'is-weekend', today && 'is-today')}
                  onClick={(event) => handleColumnClick(event, key)}
                >
                  {positioned.map(({ event, col, cols }) => {
                    const calendar = calendarMap.get(event.calendarId);
                    const color = calendar?.color ?? '#4F7DF3';
                    const start = timeToMinutes(event.startTime) - startHour * 60;
                    const top = (start / 60) * HOUR_HEIGHT;
                    const height = Math.max(24, (eventDurationMinutes(event) / 60) * HOUR_HEIGHT - 3);
                    const compact = height < 44;
                    const style = {
                      top,
                      height,
                      left: `calc(${(col / cols) * 100}% + 2px)`,
                      width: `calc(${(1 / cols) * 100}% - 4px)`,
                      backgroundColor: hexToRgba(color, 0.14),
                      borderLeftColor: color,
                    } as CSSProperties;

                    return (
                      <div
                        key={event.id}
                        className={cx('week-event', compact && 'is-compact')}
                        style={style}
                        role="button"
                        tabIndex={0}
                        onClick={(clickEvent) => {
                          clickEvent.stopPropagation();
                          onOpenEvent(event.id);
                        }}
                        onKeyDown={(keyEvent) => handleEventKeyDown(keyEvent, event.id)}
                        title={`${event.title} · ${formatEventRange(event.startTime, event.endTime, timeFormat)}${
                          event.location ? ` · ${event.location}` : ''
                        }`}
                      >
                        {compact ? (
                          <>
                            <span className="week-event-time-inline">
                              {compactTime(event.startTime, timeFormat)}
                            </span>
                            <span className="week-event-title">{event.title}</span>
                          </>
                        ) : (
                          <>
                            <span className="week-event-time">
                              {compactTime(event.startTime, timeFormat)} –{' '}
                              {compactTime(event.endTime, timeFormat)}
                            </span>
                            <span className="week-event-title">{event.title}</span>
                            {height >= 64 && event.location && (
                              <span className="week-event-location">
                                <MapPin size={11} />
                                {event.location}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    );
                  })}

                  {today && showNow && (
                    <div className="week-now" style={{ top: nowTop }} aria-hidden="true">
                      <span />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
