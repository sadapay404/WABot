// Nexus Whatsmeow once-view probe.
//
// This is deliberately a small, separate diagnostic companion. It does not
// import Nexus data, send messages, download media, request missing content, or
// print QR/session/message contents. Its only purpose is to answer whether the
// independent whatsmeow library receives a usable once-view media envelope.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"syscall"
	"time"

	_ "github.com/mattn/go-sqlite3"
	qrcode "github.com/skip2/go-qrcode"
	"go.mau.fi/whatsmeow"
	waE2E "go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types/events"
	waLog "go.mau.fi/whatsmeow/util/log"
)

const (
	probeDirName = ".nexus-whatsmeow-once-probe"
	qrFileName  = "linking-qr.png"
	resultName  = "latest-observation.json"
)

type observation struct {
	At             string `json:"at"`
	Result         string `json:"result"`
	Source         string `json:"source,omitempty"`
	MediaType      string `json:"media_type,omitempty"`
	HasMediaKey    bool   `json:"has_media_key,omitempty"`
	HasDirectPath  bool   `json:"has_direct_path,omitempty"`
	IsViewOnceV2   bool   `json:"is_view_once_v2,omitempty"`
	IsV2Extension  bool   `json:"is_v2_extension,omitempty"`
	Detail         string `json:"detail,omitempty"`
}

type probe struct {
	dir          string
	qrPath       string
	resultPath   string
	mu           sync.Mutex
	qrExpiry     *time.Timer
	qrGeneration uint64
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	p, err := newProbe()
	if err != nil {
		fmt.Fprintln(os.Stderr, "once-view probe could not prepare its private local directory")
		os.Exit(1)
	}
	defer p.removeQR()

	if err := p.run(ctx); err != nil && ctx.Err() == nil {
		// Do not print low-level errors: some third-party transport errors include
		// protocol data that does not belong in terminal scrollback.
		fmt.Fprintln(os.Stderr, "once-view probe stopped because its transport could not start or stay connected")
		os.Exit(1)
	}
}

func newProbe() (*probe, error) {
	dir := os.Getenv("NEXUS_WM_PROBE_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, err
		}
		dir = filepath.Join(home, probeDirName)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return nil, err
	}
	return &probe{
		dir:        dir,
		qrPath:     filepath.Join(dir, qrFileName),
		resultPath: filepath.Join(dir, resultName),
	}, nil
}

func (p *probe) run(ctx context.Context) error {
	dsn := fmt.Sprintf("file:%s?_foreign_keys=on", filepath.Join(p.dir, "auth.db"))
	container, err := sqlstore.New(ctx, "sqlite3", dsn, waLog.Noop)
	if err != nil {
		return err
	}
	defer container.Close()

	device, err := container.GetFirstDevice(ctx)
	if err != nil {
		return err
	}
	client := whatsmeow.NewClient(device, waLog.Noop)
	// A diagnostic should never turn a missing payload into an aggressive retry
	// loop or reconnect storm.
	client.EnableAutoReconnect = false
	client.AutomaticMessageRerequestFromPhone = false
	client.AddEventHandler(p.eventHandler)

	if client.Store.ID == nil {
		return p.pair(ctx, client)
	}

	if err := client.Connect(); err != nil {
		return err
	}
	fmt.Printf("once-view probe connected; waiting for a controlled test message\n")
	<-ctx.Done()
	client.Disconnect()
	return nil
}

func (p *probe) pair(ctx context.Context, client *whatsmeow.Client) error {
	qrChannel, err := client.GetQRChannel(ctx)
	if err != nil {
		return err
	}
	if err = client.Connect(); err != nil {
		return err
	}

	for item := range qrChannel {
		switch item.Event {
		case whatsmeow.QRChannelEventCode:
			if err := p.saveQR(item.Code, item.Timeout); err != nil {
				return err
			}
			// Deliberately name only the local file, never the QR string itself.
			fmt.Printf("fresh linking QR saved locally: %s\n", p.qrPath)
		case "success":
			p.removeQR()
			fmt.Printf("once-view probe linked and connected; waiting for a controlled test message\n")
			<-ctx.Done()
			client.Disconnect()
			return nil
		case "timeout":
			p.removeQR()
			return fmt.Errorf("linking timed out")
		case whatsmeow.QRChannelEventError:
			p.removeQR()
			return fmt.Errorf("linking failed")
		default:
			p.removeQR()
			return fmt.Errorf("linking did not complete")
		}
	}
	return fmt.Errorf("linking channel closed")
}

func (p *probe) eventHandler(raw any) {
	switch evt := raw.(type) {
	case *events.UndecryptableMessage:
		if evt.IsUnavailable && evt.UnavailableType == events.UnavailableTypeViewOnce {
			p.record(observation{
				At:     time.Now().UTC().Format(time.RFC3339),
				Result: "unavailable_from_server",
				Source: "direct_once_view",
				Detail: "WhatsApp supplied no ciphertext/content to this linked companion",
			})
			fmt.Println("once-view observation: unavailable from server; no content was supplied")
		}
	case *events.Message:
		if evt.IsViewOnce {
			p.recordPayload("direct_once_view", evt.Message, evt.IsViewOnceV2, evt.IsViewOnceV2Extension)
			return
		}

		// A reply-triggered bot receives a normal outgoing reply that may carry a
		// quoted once-view envelope. Inspect only that envelope's presence and
		// media metadata; never read the reply text or retrieve the media.
		quoted := quotedMessage(evt.Message)
		if quoted == nil {
			return
		}
		payload, isV2, isV2Extension, isViewOnce := unwrapQuotedViewOnce(quoted)
		if !isViewOnce {
			p.record(observation{
				At:     time.Now().UTC().Format(time.RFC3339),
				Result: "reply_quote_missing_view_once_payload",
				Source: "reply_quote_context",
				Detail: "A reply quote arrived, but WhatsApp did not include a once-view payload in its quote context",
			})
			fmt.Println("once-view observation: reply quote contains no once-view payload")
			return
		}
		p.recordPayload("reply_quote_context", payload, isV2, isV2Extension)
	}
}

func (p *probe) recordPayload(source string, message *waE2E.Message, isV2, isV2Extension bool) {
	mediaType, hasKey, hasPath := mediaFacts(message)
	result := "payload_missing_media_metadata"
	detail := "A once-view envelope arrived, but it has no usable media key or direct path"
	if source == "reply_quote_context" {
		detail = "A reply quote contained a once-view envelope, but it has no usable media key or direct path"
	}
	if hasKey && hasPath {
		result = "usable_payload_received"
		detail = "A once-view envelope contains the metadata required for a client to download media"
		if source == "reply_quote_context" {
			detail = "A reply quote contained the metadata required for a client to download media"
		}
	}
	p.record(observation{
		At:            time.Now().UTC().Format(time.RFC3339),
		Result:        result,
		Source:        source,
		MediaType:     mediaType,
		HasMediaKey:   hasKey,
		HasDirectPath: hasPath,
		IsViewOnceV2:  isV2,
		IsV2Extension: isV2Extension,
		Detail:        detail,
	})
	fmt.Printf("once-view observation (%s): %s\n", source, result)
}

func quotedMessage(message *waE2E.Message) *waE2E.Message {
	if message == nil {
		return nil
	}
	if value := message.GetExtendedTextMessage(); value != nil {
		return value.GetContextInfo().GetQuotedMessage()
	}
	if value := message.GetImageMessage(); value != nil {
		return value.GetContextInfo().GetQuotedMessage()
	}
	if value := message.GetVideoMessage(); value != nil {
		return value.GetContextInfo().GetQuotedMessage()
	}
	if value := message.GetAudioMessage(); value != nil {
		return value.GetContextInfo().GetQuotedMessage()
	}
	if value := message.GetDocumentMessage(); value != nil {
		return value.GetContextInfo().GetQuotedMessage()
	}
	return nil
}

func unwrapQuotedViewOnce(message *waE2E.Message) (payload *waE2E.Message, isV2, isV2Extension, isViewOnce bool) {
	if message == nil {
		return nil, false, false, false
	}
	if ephemeral := message.GetEphemeralMessage().GetMessage(); ephemeral != nil {
		message = ephemeral
	}
	if value := message.GetViewOnceMessage().GetMessage(); value != nil {
		return value, false, false, true
	}
	if value := message.GetViewOnceMessageV2().GetMessage(); value != nil {
		return value, true, false, true
	}
	if value := message.GetViewOnceMessageV2Extension().GetMessage(); value != nil {
		return value, true, true, true
	}
	return message, false, false, false
}

func mediaFacts(message *waE2E.Message) (mediaType string, hasKey, hasPath bool) {
	if message == nil {
		return "other", false, false
	}
	if value := message.GetImageMessage(); value != nil {
		return "image", len(value.GetMediaKey()) > 0, value.GetDirectPath() != ""
	}
	if value := message.GetVideoMessage(); value != nil {
		return "video", len(value.GetMediaKey()) > 0, value.GetDirectPath() != ""
	}
	if value := message.GetAudioMessage(); value != nil {
		return "audio", len(value.GetMediaKey()) > 0, value.GetDirectPath() != ""
	}
	return "other", false, false
}

func (p *probe) record(value observation) {
	p.mu.Lock()
	defer p.mu.Unlock()
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return
	}
	p.writePrivateAtomic(p.resultPath, data)
}

func (p *probe) saveQR(code string, expiresIn time.Duration) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	temp := fmt.Sprintf("%s.%d.tmp", p.qrPath, os.Getpid())
	if err := qrcode.WriteFile(code, qrcode.Medium, 480, temp); err != nil {
		return err
	}
	if err := os.Chmod(temp, 0o600); err != nil {
		_ = os.Remove(temp)
		return err
	}
	if err := os.Rename(temp, p.qrPath); err != nil {
		_ = os.Remove(temp)
		return err
	}
	if err := os.Chmod(p.qrPath, 0o600); err != nil {
		return err
	}

	if p.qrExpiry != nil {
		p.qrExpiry.Stop()
	}
	p.qrGeneration++
	generation := p.qrGeneration
	if expiresIn > 0 {
		p.qrExpiry = time.AfterFunc(expiresIn, func() {
			p.removeQRGeneration(generation)
		})
	}
	return nil
}

func (p *probe) removeQR() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.qrGeneration++
	if p.qrExpiry != nil {
		p.qrExpiry.Stop()
		p.qrExpiry = nil
	}
	p.removeQRLocked()
}

func (p *probe) removeQRGeneration(generation uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if generation != p.qrGeneration {
		return
	}
	p.qrExpiry = nil
	p.removeQRLocked()
}

func (p *probe) removeQRLocked() {
	if err := os.Remove(p.qrPath); err != nil && !os.IsNotExist(err) {
		fmt.Fprintln(os.Stderr, "could not remove the local linking QR")
	}
}

func (p *probe) writePrivateAtomic(target string, content []byte) {
	temp := fmt.Sprintf("%s.%d.tmp", target, os.Getpid())
	if err := os.WriteFile(temp, content, 0o600); err != nil {
		return
	}
	if err := os.Rename(temp, target); err != nil {
		_ = os.Remove(temp)
		return
	}
	_ = os.Chmod(target, 0o600)
}
