package com.itsheco.workhours;

import static org.junit.Assert.*;
import org.junit.Test;

public class InterstitialFrequencyPolicyTest {
    @Test public void firstSaveDoesNotShowAndSecondCanShow() {
        int first = InterstitialFrequencyPolicy.nextCount(0);
        assertFalse(InterstitialFrequencyPolicy.canShow(first, 0, 1000));
        int second = InterstitialFrequencyPolicy.nextCount(first);
        assertTrue(InterstitialFrequencyPolicy.canShow(second, 0, 1000));
        assertEquals(second, InterstitialFrequencyPolicy.nextCount(second));
    }
    @Test public void cooldownAndCountBothRequired() {
        long previous = 10_000L;
        long interval = InterstitialFrequencyPolicy.MIN_INTERVAL_MS;
        assertFalse(InterstitialFrequencyPolicy.canShow(2, previous, previous + interval - 1));
        assertTrue(InterstitialFrequencyPolicy.canShow(2, previous, previous + interval));
        assertFalse(InterstitialFrequencyPolicy.canShow(1, previous, previous + interval));
        assertFalse(InterstitialFrequencyPolicy.canShow(2, previous, previous - 1));
    }
}
