package cluster

import "testing"

// After a primary's host was renamed (mondir1 and mondir2 became indir1 and indir2 in the field), the replica learned the primary's new name as a peer but
// kept following "mondir1:11162", which named no member: the cluster split, and settings sync stopped.
func TestRenamedPrimaryIsFollowed(t *testing.T) {
	n, err := LoadOrCreateClusterNode(t.TempDir(), "indir2:11162")
	if err != nil {
		t.Fatal(err)
	}
	n.St.Epoch, n.St.Role, n.St.PrimaryAddr = 43, RoleReplica, "mondir1:11162"
	n.St.Peers = []ClusterPeer{{Addr: "mondir1:11162", Fp: "f1", NodeID: "id1"}}

	// the primary comes back under its new name: the same node ID, so the primary goes with it
	if !n.AddPeer(ClusterPeer{Addr: "indir1:11162", Fp: "f1", NodeID: "id1"}) {
		t.Fatal("the renamed peer was not recorded")
	}
	if s := n.Snapshot(); s.PrimaryAddr != "indir1:11162" || s.Role != RoleReplica || s.Epoch != 43 {
		t.Fatalf("after the rename: primary %s role %s epoch %d", s.PrimaryAddr, s.Role, s.Epoch)
	}

	// a replica already stuck on the old name (as in the field): the member that says it is primary is followed
	n.St.PrimaryAddr = "mondir1:11162"
	if n.FollowRenamedPrimary(42, "indir1:11162") {
		t.Fatal("followed a claim from another epoch")
	}
	if n.FollowRenamedPrimary(43, "stranger:11162") {
		t.Fatal("followed a node that is not a member")
	}
	if !n.FollowRenamedPrimary(43, "indir1:11162") || n.Snapshot().PrimaryAddr != "indir1:11162" {
		t.Fatalf("the stuck replica still follows %s", n.Snapshot().PrimaryAddr)
	}

	// a real split (both primaries are members) is left to the operator
	n.St.Peers = append(n.St.Peers, ClusterPeer{Addr: "indir3:11162", Fp: "f3", NodeID: "id3"})
	if n.FollowRenamedPrimary(43, "indir3:11162") {
		t.Fatal("a real conflict between two members was resolved without the operator")
	}
}
