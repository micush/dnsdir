package web

import (
	"dnsdir/internal/core"
)

func init() { core.DnsRetryEvery = 0 } // see dnsRetryEvery; the tests of the retries set it themselves
