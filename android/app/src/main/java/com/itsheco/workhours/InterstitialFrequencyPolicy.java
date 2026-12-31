package com.itsheco.workhours;

/** Device-wide frequency policy, independent of user identity and wage data. */
final class InterstitialFrequencyPolicy {
    static final int MIN_NEW_RECORDS = 2;
    static final long MIN_INTERVAL_MS = 5 * 60 * 1000L;

    private InterstitialFrequencyPolicy() {}

    static int nextCount(int previous) {
        return Math.min(MIN_NEW_RECORDS, Math.max(0, Math.min(previous, MIN_NEW_RECORDS)) + 1);
    }

    static boolean canShow(int count, long lastShow, long now) {
        return count >= MIN_NEW_RECORDS &&
            (lastShow == 0L || (now >= lastShow && now - lastShow >= MIN_INTERVAL_MS));
    }
}
