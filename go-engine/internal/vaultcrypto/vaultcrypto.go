package vaultcrypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"regexp"
	"strings"
)

const (
	DefaultIterations = 210000
	SaltBytes         = 16
	NonceBytes        = 12
)

// PayloadV1 与 TS 端 cryptoService.ts 100% 互通的密文信封。
type PayloadV1 struct {
	V     int    `json:"v"`
	Alg   string `json:"alg"`
	KDF   string `json:"kdf"`
	Iter  int    `json:"iter"`
	Salt  string `json:"salt"`
	Nonce string `json:"nonce"`
	CT    string `json:"ct"`
}

var cipherBlockRe = regexp.MustCompile("(?s)```owb-vault-cipher\\r?\\n(.*?)\\r?\\n```")

// pbkdf2SHA256 零外部依赖纯 Go 标准库实现 PBKDF2-HMAC-SHA256（RFC 2898），生成 32 字节 AES-256 密钥。
func pbkdf2SHA256(password, salt []byte, iter, keyLen int) []byte {
	prf := func(key, data []byte) []byte {
		h := hmac.New(sha256.New, key)
		h.Write(data)
		return h.Sum(nil)
	}
	hashLen := sha256.Size
	numBlocks := (keyLen + hashLen - 1) / hashLen
	dk := make([]byte, 0, numBlocks*hashLen)
	var blockBuf [4]byte

	for block := 1; block <= numBlocks; block++ {
		binary.BigEndian.PutUint32(blockBuf[:], uint32(block))
		u := make([]byte, 0, len(salt)+4)
		u = append(u, salt...)
		u = append(u, blockBuf[:]...)
		u = prf(password, u)
		t := make([]byte, len(u))
		copy(t, u)
		for i := 1; i < iter; i++ {
			u = prf(password, u)
			for j := range t {
				t[j] ^= u[j]
			}
		}
		dk = append(dk, t...)
	}
	return dk[:keyLen]
}

// EncryptMarkdown 使用 AES-256-GCM 将明文 Markdown 加密为混淆密文块。
func EncryptMarkdown(plaintext, passphrase string, iter int) (string, error) {
	if len(passphrase) < 4 {
		return "", fmt.Errorf("加密口令长度至少 4 位")
	}
	if iter <= 0 {
		iter = DefaultIterations
	}
	salt := make([]byte, SaltBytes)
	nonce := make([]byte, NonceBytes)
	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return "", err
	}
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}

	key := pbkdf2SHA256([]byte(passphrase), salt, iter, 32)
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	ct := gcm.Seal(nil, nonce, []byte(plaintext), nil)

	payload := PayloadV1{
		V:     1,
		Alg:   "AES-256-GCM",
		KDF:   "PBKDF2-SHA256",
		Iter:  iter,
		Salt:  base64.StdEncoding.EncodeToString(salt),
		Nonce: base64.StdEncoding.EncodeToString(nonce),
		CT:    base64.StdEncoding.EncodeToString(ct),
	}
	rawJSON, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	b64 := base64.StdEncoding.EncodeToString(rawJSON)
	var wrapped strings.Builder
	for i := 0; i < len(b64); i += 72 {
		end := i + 72
		if end > len(b64) {
			end = len(b64)
		}
		wrapped.WriteString(b64[i:end])
		if end < len(b64) {
			wrapped.WriteByte('\n')
		}
	}

	return fmt.Sprintf("---\nowb_encrypted: true\nowb_cipher_version: 1\n---\n\n> 🔒 此笔记已通过 Obsidian Workbench AES-256-GCM 认证加密混淆。\n\n```owb-vault-cipher\n%s\n```\n", wrapped.String()), nil
}

// DecryptMarkdown 解密混淆密文块，与 TS 端密文 100% 互通。
func DecryptMarkdown(encryptedMd, passphrase string) (string, error) {
	m := cipherBlockRe.FindStringSubmatch(encryptedMd)
	if len(m) < 2 {
		return "", fmt.Errorf("未找到有效的 owb-vault-cipher 密文块")
	}
	compact := strings.Join(strings.Fields(m[1]), "")
	rawJSON, err := base64.StdEncoding.DecodeString(compact)
	if err != nil {
		return "", fmt.Errorf("密文 Base64 解析失败: %w", err)
	}
	var payload PayloadV1
	if err := json.Unmarshal(rawJSON, &payload); err != nil {
		return "", fmt.Errorf("密文信封损坏: %w", err)
	}
	salt, err := base64.StdEncoding.DecodeString(payload.Salt)
	if err != nil {
		return "", err
	}
	nonce, err := base64.StdEncoding.DecodeString(payload.Nonce)
	if err != nil {
		return "", err
	}
	ct, err := base64.StdEncoding.DecodeString(payload.CT)
	if err != nil {
		return "", err
	}
	iter := payload.Iter
	if iter <= 0 {
		iter = DefaultIterations
	}
	key := pbkdf2SHA256([]byte(passphrase), salt, iter, 32)
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	pt, err := gcm.Open(nil, nonce, ct, nil)
	if err != nil {
		return "", fmt.Errorf("解密失败：口令错误或密文已被篡改")
	}
	return string(pt), nil
}
