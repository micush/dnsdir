package core

type AdminCert struct {
	CertPEM string `json:"cert_pem"`
	KeyPEM  string `json:"key_pem"`
}

// UpdateView is the update status for the CLI/GUI.
type UpdateView struct {
	Running       string         `json:"running"`
	SourceVersion string         `json:"source_version"`
	Intent        UpdateIntent   `json:"intent"`
	Nodes         []UpdateNode   `json:"nodes"`
	History       []UpdateEvent  `json:"history"`
	Toolchain     string         `json:"toolchain"`
	Notice        string         `json:"notice,omitempty"`
	Busy          bool           `json:"busy"`
	Phase         string         `json:"phase,omitempty"`
	Self          string         `json:"self"`
	Clustered     bool           `json:"clustered"`
	Last          *UpdateEvent   `json:"last,omitempty"`
	Extra         map[string]any `json:"extra,omitempty"`
	Waiting       string         `json:"waiting,omitempty"` // why this node is holding back its queued update
}

type UpdateNode struct {
	Addr      string `json:"addr"`
	Self      bool   `json:"self"`
	Reachable bool   `json:"reachable"`
	Running   string `json:"running"`
	Source    string `json:"source"`
	Queued    bool   `json:"queued"`
	Updating  bool   `json:"updating"`
	Failed    string `json:"failed,omitempty"`
	SoakSec   int    `json:"soak_sec,omitempty"`
	// Restarting: not answering, but it was installing an update when last seen (see PeerView.Restarting)
	Restarting bool `json:"restarting,omitempty"`
	Behind     bool `json:"behind"`
}
