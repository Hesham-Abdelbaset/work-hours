package com.itsheco.workhours;

/** Device-wide ad pacing. Count genuine form actions and successful saves, not time or records. */
final class InterstitialFrequencyPolicy {
    static final int MIN_USER_ACTIONS = 2;

    private InterstitialFrequencyPolicy() {}

    static int nextCount(int previous) {
        return Math.min(MIN_USER_ACTIONS, Math.max(0, Math.min(previous, MIN_USER_ACTIONS)) + 1);
    }

    static boolean canShow(int count) {
        return count >= MIN_USER_ACTIONS;
    }
}
