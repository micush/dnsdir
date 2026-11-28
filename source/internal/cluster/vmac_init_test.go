package cluster

import (
	"dnsdir/internal/core"
)

func init() { core.VmacAutoOff.Store(true) }
