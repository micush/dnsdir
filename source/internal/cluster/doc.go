// Package cluster is the cluster of dnsdir nodes: the signed and pinned channel between them, joining and leaving, the
// primary election, shared settings, rolling updates, the server history across the nodes, cache warming, and what each node reports to the
// others.  It reaches its own node through ClusterHost.
package cluster
