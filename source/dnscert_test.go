package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"testing"
	"time"

	"dnsdir/internal/core"
)

func TestClusterDNSCertificateReplication(t *testing.T) {
	a, b := newTNode(t, "A"), newTNode(t, "B")
	b.join(a)
	b.sync()
	ca := newTestCA(t)
	k, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	chain := string(ca.issue(t, &k.PublicKey, time.Now().Add(72*time.Hour), "dns.test"))
	if _, _, err := a.mg.DNSTLSInstall(chain, string(ecKeyPEM(k)), "alice"); err != nil {
		t.Fatal(err)
	}
	b.sync()
	if s := b.mg.dnscerts.Status(); s.Source != core.CertSourceCluster || s.Fingerprint != a.mg.dnscerts.Status().Fingerprint {
		t.Fatalf("B must present A's DNS certificate: %+v", s)
	}
	if b.mg.certs.Status().Source != core.CertSourceSelfSigned {
		t.Fatal("the GUI certificate is not touched")
	}
	// from the replica, through the primary
	k2, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	chain2 := string(ca.issue(t, &k2.PublicKey, time.Now().Add(96*time.Hour), "dns2.test"))
	if _, _, err := b.mg.DNSTLSInstall(chain2, string(ecKeyPEM(k2)), "bob"); err != nil {
		t.Fatal(err)
	}
	if a.mg.dnscerts.Status().Fingerprint != b.mg.dnscerts.Status().Fingerprint {
		t.Fatal("replica install must end up on both nodes")
	}
	if _, err := b.mg.DNSTLSRevert("bob"); err != nil {
		t.Fatal(err)
	}
	if a.mg.dnscerts.Status().Source != core.CertSourceGUI || b.mg.dnscerts.Status().Source != core.CertSourceGUI {
		t.Fatal("revert must reach both nodes")
	}
}
