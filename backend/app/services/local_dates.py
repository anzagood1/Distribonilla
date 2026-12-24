"""Days in Ecuador, for date filters and reports. Instants are stored in UTC."""

from datetime import UTC, date, datetime, time, timedelta, timezone

# Mainland Ecuador has no DST. A fixed offset also works on Windows without tzdata.
GUAYAQUIL = timezone(timedelta(hours=-5), "America/Guayaquil")


def utc_bounds(
    from_date: date | None, to_date: date | None
) -> tuple[datetime | None, datetime | None]:
    """UTC start (inclusive) and end (exclusive) of a range of whole local days."""

    def midnight(day: date) -> datetime:
        return datetime.combine(day, time.min, GUAYAQUIL).astimezone(UTC)

    # The day after date.max does not exist, and nothing can be later: no upper bound.
    has_end = to_date is not None and to_date < date.max
    return (
        midnight(from_date) if from_date else None,
        midnight(to_date + timedelta(days=1)) if has_end else None,
    )


def local_date(moment: datetime) -> date:
    return moment.astimezone(GUAYAQUIL).date()
