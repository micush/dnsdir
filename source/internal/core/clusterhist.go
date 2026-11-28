package core

// A gateway's graph is drawn from every node's history: which node a client's queries land on is up to the clients and the
// network, so one node alone shows holes whenever the traffic went elsewhere. The node asked sums its own buckets with
// every reachable peer's. A server's or a domain's is kept by each node that probes it, which is the nodes that serve the
// gateway it is on: when the node asked has none, it asks the others (see the stats operation).

type HistAsk struct {
	Key  string `json:"key"`
	From int64  `json:"from"`
	To   int64  `json:"to"`
}
