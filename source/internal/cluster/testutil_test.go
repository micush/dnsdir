package cluster

import (
	"strconv"

	"dnsdir/internal/core"
)

func mustInt(s string) int {
	n, err := strconv.Atoi(s)
	if err != nil {
		panic(err)
	}
	return n
}

func init() { core.DnsRetryEvery = 0 } // see dnsRetryEvery; the tests of the retries set it themselves
