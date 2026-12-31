package com.itsheco.workhours;

/** JVM-only executable test; Android's current Gradle setup has no unit-test task. */
public final class InterstitialFrequencyPolicyTest {
    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        int first = InterstitialFrequencyPolicy.nextCount(0);
        check(!InterstitialFrequencyPolicy.canShow(first, 0, 1000), "first save excluded");
        int second = InterstitialFrequencyPolicy.nextCount(first);
        check(InterstitialFrequencyPolicy.canShow(second, 0, 1000), "second save eligible");
        check(second == InterstitialFrequencyPolicy.nextCount(second), "count capped");
        long previous = 10_000L;
        long interval = InterstitialFrequencyPolicy.MIN_INTERVAL_MS;
        check(!InterstitialFrequencyPolicy.canShow(2, previous, previous + interval - 1), "cooldown enforced");
        check(InterstitialFrequencyPolicy.canShow(2, previous, previous + interval), "cooldown completed");
        check(!InterstitialFrequencyPolicy.canShow(1, previous, previous + interval), "count enforced");
        check(!InterstitialFrequencyPolicy.canShow(2, previous, previous - 1), "clock rollback fails closed");
        System.out.println("All 7 native interstitial frequency checks passed.");
    }
}
