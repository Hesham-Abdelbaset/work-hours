package com.itsheco.workhours;

import org.junit.Test;
import static org.junit.Assert.*;

public class BannerGeometryTest {
    @Test public void onlyFullyVisibleSlotsAreValid() {
        assertTrue(BannerGeometry.validCssRect(16, 300, 358, 62, 390, 844));
        assertFalse(BannerGeometry.validCssRect(16, -1, 358, 62, 390, 844));
        assertFalse(BannerGeometry.validCssRect(16, 820, 358, 62, 390, 844));
        assertFalse(BannerGeometry.validCssRect(20, 300, 400, 62, 390, 844));
        assertFalse(BannerGeometry.validCssRect(Double.NaN, 300, 300, 62, 390, 844));
    }
    @Test public void nativeViewportMustMatchAndOverlayMustFit() {
        assertTrue(BannerGeometry.matchesViewport(2.0, 844, 1688));
        assertFalse(BannerGeometry.matchesViewport(2.0, 844, 1200));
        assertTrue(BannerGeometry.fitsPixels(32, 600, 716, 124, 780, 1688));
        assertFalse(BannerGeometry.fitsPixels(32, 1600, 716, 124, 780, 1688));
        assertFalse(BannerGeometry.fitsPixels(-5, 600, 716, 124, 780, 1688));
    }
}
