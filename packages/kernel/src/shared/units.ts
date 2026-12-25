/** Units, so that a quantity in the code reads as what it is. */
export const MS_PER_SECOND = 1_000;
export const SECONDS_PER_MINUTE = 60;
export const MS_PER_MINUTE = SECONDS_PER_MINUTE * MS_PER_SECOND;

export const MINUTES_PER_HOUR = 60;
export const HOURS_PER_DAY = 24;
export const MS_PER_DAY = HOURS_PER_DAY * MINUTES_PER_HOUR * MS_PER_MINUTE;

/** Money is counted in millionths of a dollar, so that sums are whole numbers. */
export const MICRO_USD_PER_USD = 1_000_000;

/** Space is counted in bytes, and told in gigabytes as the makers of disks count them: a thousand millions. */
export const BYTES_PER_GIGABYTE = 1_000_000_000;
export const BYTES_PER_MEGABYTE = 1_000_000;
