.PHONY: wasm cli test clean

GOROOT := $(shell go env GOROOT)
WASM_EXEC := $(shell [ -f "$(GOROOT)/lib/wasm/wasm_exec.js" ] && echo "$(GOROOT)/lib/wasm/wasm_exec.js" || echo "$(GOROOT)/misc/wasm/wasm_exec.js")

wasm:
	GOOS=js GOARCH=wasm go build -ldflags="-s -w" -o ../workbench.wasm ./cmd/wasm
	cp "$(WASM_EXEC)" ../wasm_exec.js
	@echo "Built ../workbench.wasm + ../wasm_exec.js for Obsidian Workbench UI"

cli:
	go build -ldflags="-s -w" -o ../bin/workbenchd ./cmd/workbenchd
	@echo "Built ../bin/workbenchd"

test:
	go test -v -race ./...

clean:
	rm -rf ../bin ../workbench.wasm ../wasm_exec.js
