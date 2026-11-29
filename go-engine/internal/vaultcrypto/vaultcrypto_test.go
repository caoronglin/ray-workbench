package vaultcrypto

import "testing"

func TestEncryptDecryptRoundtrip(t *testing.T) {
	orig := "# 机密笔记\n\n银行卡与密码思路：Secret-12345"
	enc, err := EncryptMarkdown(orig, "my-strong-pass", 1000)
	if err != nil {
		t.Fatalf("EncryptMarkdown error: %v", err)
	}
	if enc == orig || len(enc) < 100 {
		t.Fatalf("expected obfuscated cipher block, got: %s", enc)
	}
	dec, err := DecryptMarkdown(enc, "my-strong-pass")
	if err != nil || dec != orig {
		t.Fatalf("DecryptMarkdown failed: got=%q, err=%v", dec, err)
	}
	if _, err := DecryptMarkdown(enc, "wrong-pass"); err == nil {
		t.Fatal("expected wrong passphrase to fail authentication")
	}
}
