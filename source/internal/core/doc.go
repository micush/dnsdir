// Package core is the base of dnsdir that every other part builds on: the configuration and its checks, the gateway engines
// (VRRP, CARP, anycast, BGP, OSPF), the DNS service (the front end on UDP, TCP, DoT and DoH, the pools of upstream servers,
// the cache, block lists, policies and the query statistics), the supervisor, certificates (with ACME), backups, updates,
// captures, and the small helpers they share.
package core
