package core

import "testing"

func TestSplitCacheKeyRefusesATypeOver16Bits(t *testing.T) {
	if _, qt, _, _, _, ok := splitCacheKey("a.example|65535|1|0|0|"); !ok || qt != 65535 {
		t.Fatalf("the largest type: %d %v", qt, ok)
	}
	for _, bad := range []string{"65536", "-1", "x"} {
		if _, _, _, _, _, ok := splitCacheKey("a.example|" + bad + "|1|0|0|"); ok {
			t.Errorf("type %q was accepted", bad)
		}
	}
}
