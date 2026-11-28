package core

type ProxyReq struct {
	User   string `json:"user"`
	Method string `json:"method"`
	Path   string `json:"path"` // /api/...?query
	CT     string `json:"ct,omitempty"`
	Body   []byte `json:"body,omitempty"`
	RO     bool   `json:"ro,omitempty"` // the user is on a read-only account: the other node holds the line too
}

type ProxyResp struct {
	Status int    `json:"status"`
	CT     string `json:"ct,omitempty"`
	Disp   string `json:"disp,omitempty"`
	Body   []byte `json:"body,omitempty"`
}
