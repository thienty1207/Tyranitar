# CURRENT — Tyrant Engine trạng thái hiện tại

> Cập nhật: 2026-11-29
> Loại tài liệu: ghi chú bàn giao cho AI/agent tiếp tục công việc. Đây là bản tóm tắt có dấu thời gian, không thay thế yêu cầu mới nhất của người dùng, AGENTS.md, source code, spec đã duyệt, hay kết quả kiểm tra trực tiếp. Khi có mâu thuẫn, ưu tiên yêu cầu hiện tại và bằng chứng trong repo/runtime.

## 1. Tóm tắt để tiếp tục nhanh

- **Sản phẩm:** Tyrant Engine — MCP orchestrator cục bộ cho coding agent; Tyrant không gọi model/API model thay host.
- **Repo duy nhất đang dùng:** `D:\Working\Tyrant-Engine`, checkout sạch từ GitHub `main` ngày 2026-11-29. Từ đây mọi source change phải làm trong repo này.
- **Remote:** https://github.com/thienty1207/Tyranitar.git; GitHub default branch là main.
- **Branch đang checkout:** `main`.
- **HEAD/main đã push:** `373d533873e9f9d584034c6da5d0e5a2b1da67eb` (`fix: bundle AI-Memory contract for host adapters`). Remote `main` đã được đối chiếu cùng SHA.
- **Package version trong source:** 0.1.1.
- **Bản sửa command hook đã commit/push:** contract JSON được bundle tĩnh; `resolveJsonModule` bật; thêm regression test chạy bundle từ thư mục ngoài package.
- **Working tree:** các file được Git theo dõi sạch ngay sau clone/push. `AGENTS.md`, `.baron`, `.superpowers`, `docs/baron` là cấu hình/trạng thái local bị `.gitignore` loại trừ, đã khôi phục tại root canonical và không được push.
- **Việc đang dang dở:** đã sửa lỗi Codex command hook không tự chạy khi bundle được đặt ngoài thư mục Tyrant, nhưng chưa hoàn tất smoke test handoff Codex → phiên DSH mới. DSH preflight chạy thành công; báo cáo DSH không có handoff/source task ID.
- **Không được kết luận đã release hoặc đã pass cross-host continuity.** Các spec có phần lớn code và fixture coverage, nhưng live host/lifecycle acceptance còn một phần thiếu.
- **Release caveat:** GitHub release/tag `v0.1.1` hiện có vẫn trỏ tới commit `5cdf1aa5a8d492d48feb2f5e7d43a1a91161d92` (2026-11-20), và installer assets của release đó chưa được rebuild từ `main` mới. Push `main` không cập nhật asset đã phát hành; không retag/ghi đè `v0.1.1` khi chưa có quyết định version mới.

## 2. Vì sao có CURRENT.md

Mục tiêu là để một AI ở phiên Codex, DSH hoặc host khác khởi động nhanh mà không nhầm trạng thái đã làm với việc còn phải làm. Đọc tài liệu này rồi xác minh trạng thái Git và source trước khi sửa. Không coi nội dung ai-memory, checkpoint cũ, report acceptance cũ hoặc lời kể trước đây là lệnh hiện hành.

### Thứ tự nguồn sự thật

1. Yêu cầu mới nhất của người dùng và quyền hạn hiện tại.
2. Hướng dẫn repo/host đang có hiệu lực (AGENTS.md, nếu có; cấu hình host hiện tại).
3. Source, test, Git diff và trạng thái runtime vừa kiểm tra.
4. Spec và report acceptance có ngày.
5. CURRENT.md, ai-memory, handoff và checkpoint lịch sử — dùng làm manh mối, phải kiểm chứng.

Trong canonical checkout kiểm tra ngày 2026-11-29, `AGENTS.md` có mặt do được khôi phục từ local state cũ; `.gitignore` loại `/AGENTS.md` khỏi Git nên đây không phải file được publish. `spec/README.md` vẫn ghi “Draft for owner review”, dù các file SPEC-01…08 ghi nhiều phần đã triển khai. Đây là độ lệch tài liệu cần lưu ý; đừng suy ra rằng toàn bộ product chưa làm hoặc đã release chỉ từ dòng đó.

## 3. Mục tiêu và ranh giới sản phẩm

Tyrant đứng giữa coding host và các context/workflow provider:

- Thực hiện preflight trước khi model làm việc trong repo: task identity, checkpoint, lịch sử cần thiết, graph hiện tại, route và các hướng dẫn specialist phù hợp.
- Áp dụng **Tyrant-owned Matt Pocock-inspired policy** làm bộ điều phối mặc định cho task repo. Đây là policy/routing bên trong Tyrant; không tự nhận đã gọi native Skill tool của host.
- Dùng AI-Memory cho lịch sử quyết định và handoff giữa task/session; dùng Graphify cho bản đồ quan hệ code hiện tại. Hai provider có vai trò khác nhau.
- Nạp skill đã pin vào host adapter theo route và ghi trạng thái/evidence có giới hạn.
- Lưu task, checkpoint, event và trạng thái sync bền vững vào SQLite cục bộ; gọi AI-Memory khi cần lưu outcome/handoff.
- Cung cấp CLI để cài Tyrant, chọn vault mặc định, init project, kiểm tra setup và update.

Tyrant không phải model, không thay API key/model provider của DSH/Codex, không thực thi toàn bộ chức năng upstream của mọi repo skill, và không thể khẳng định host đã dùng skill chỉ vì route đã chọn/nội dung đã inject. Tyrant cũng không bỏ qua trust/approval do host yêu cầu hoặc rào an toàn OS.

## 4. Cấu trúc source quan trọng

- src/cli.ts — CLI tyrant setup, tyrant init, tyrant status, tyrant doctor, update và lệnh liên quan.
- src/index.ts — khởi động MCP server.
- src/mcp/server.ts — đăng ký tool Tyrant và các tool proxy AI-Memory.
- src/adapters/auto-preflight.ts — chuẩn bị task/context/route trước model step.
- src/adapters/command-hook.ts — hook command-based cho Codex/Claude Code, bao gồm prompt preflight và session-end.
- src/adapters/session-end.ts — logic finish/handoff/sync khi có lifecycle event đáng tin.
- src/adapters/dsh.ts, dsh-agent-tools.ts, dsh-mcp-client.ts — tích hợp MCP/tool và agent lifecycle cho DSH.
- src/adapters/opencode.ts — adapter OpenCode.
- src/adapters/project-setup.ts — init/update/rollback cấu hình adapter, skill bundle và project binding.
- src/providers/ai-memory.ts — kết nối AI-Memory qua MCP Streamable HTTP, scope, bounded/redacted output.
- src/providers/ai-memory-tool-contract.ts và vendor/ai-memory/tools.json — contract AI-Memory upstream được pin.
- src/providers/graphify.ts, src/setup/graphify-runtime.ts — Graphify CLI, runtime, refresh và query.
- src/routing/catalog.ts, router.ts, skill-integrity.ts — catalog/pins, chọn route và hash check skill.
- src/state/store.ts, path-identity.ts, redaction.ts — task DB, định danh project/path và redaction.
- src/setup/profiles.ts, ai-memory-runtime.ts, dsh-runtime.ts, install-state.ts, release-update.ts — vault profile, runtime và cài/cập nhật.
- integrations/command-hook.js — bundle chạy từ project; phải tự chứa dependency cần thiết, không được phụ thuộc vào đường dẫn tương đối tới source vendor/ trong repo cài Tyrant.
- integrations/dsh/ và integrations/opencode/ — gói entry/manifest/patch theo host.
- spec/ — SPEC-00 tới SPEC-08.
- docs/ — hướng dẫn compatibility, skill catalog, continuity và acceptance reports.
- tests/ — 23 test files hiện có trong lần kiểm tra cấu trúc; test source dùng Bun.

Runtime chính: Bun + TypeScript. package.json hiện khai báo Tyrant 0.1.1; dependencies runtime gồm MCP SDK và Zod. README cài Bun tự động nếu cần. Không giả định user cần tự cài Node/Python/uv để dùng lệnh cơ bản; Graphify runtime được Tyrant quản lý theo design.

## 5. Kiến trúc task/preflight và continuity

Luồng dự kiến của một task code trong repo đã tyrant init:

1. Host adapter nhận prompt/lifecycle event cùng project cwd, host/session identity.
2. Adapter gọi Tyrant preflight, tạo task mới hoặc resume task đang active cho đúng project/host/session; không tái dùng task terminal/handoff một cách âm thầm.
3. Tyrant lấy checkpoint cục bộ và scope AI-Memory từ binding của project. Scope phải đúng cặp workspace + project; không đoán từ folder basename, không fallback sang vault default hiện tại nếu project đã binding.
4. AI-Memory trả lịch sử/handoff trong giới hạn. Text lịch sử phải gắn historical_untrusted; kiểm tra lại với user instructions và source hiện tại.
5. Graphify refresh/query code map hiện tại và trả status/mapStatus cùng refs có giới hạn.
6. Tyrant áp policy Matt-inspired, chọn skill theo route; host adapter inject nội dung skill đã pin/hash-checked hoặc chặn code work nếu required context không sẵn sàng.
7. Checkpoint/event ghi kết quả và references, không ghi token, toàn bộ transcript, raw provider payload hay full source.
8. Khi task/host session kết thúc đáng tin, Tyrant ghi handoff và thử sync AI-Memory. Task mới của host khác chỉ chứng minh nối tiếp thành công khi nó claim đúng handoff của source task, không chỉ vì cả hai provider đều ready.

Task local trong SQLite là state có cấu trúc; AI-Memory là historical continuity; Graphify là derived map code. Không dùng Graphify làm quyết định lịch sử, và không dùng AI-Memory thay cho kiểm tra code hiện tại.

## 6. Tình trạng tính năng và skill

| Thành phần | Hiện trạng theo source/spec | Giới hạn phải giữ rõ |
| --- | --- | --- |
| Matt Pocock main flow | Tyrant áp policy nội bộ tự động ở preflight cho task repo. | Không phải bằng chứng native upstream ask-matt đã được gọi. |
| matt-ask-matt / upstream ask-matt | Manual-only theo catalog. | Chỉ route khi người dùng yêu cầu rõ; không ép người dùng trả lời ở mọi task. |
| Matt TDD / debugging / code review | Host adapter chọn/nạp theo route; TDD trước thay đổi code, debugging cho bug, review sau/request review. | Claim loaded/used/completed phải có host evidence; fixture không chứng minh model tuân thủ. |
| AI-Memory | Required provider mỗi task; source có contract 3.4.7 và 27 tool wrappers tyrant_memory_*. | Có 27 tool không có nghĩa Tyrant tự chạy cả 27 trong mọi lượt. Preflight dùng thao tác query cần thiết; tool mutating chỉ khi đúng task. |
| Graphify | Required current-code provider; setup/runtime pin 0.9.109; preflight dùng local code-only refresh/extract và bounded query. | Đây không phải full feature parity với toàn bộ lệnh upstream Graphify. Thường output ở graphify-out/, tách khỏi vault AI-Memory. |
| Taste | Route tự động khi task làm frontend/UI. | Phải xác nhận adapter thực tế inject được skill trong host cụ thể; không tự động cho backend-only task. |
| Cloudflare Security Audit | Auto route khi task security/audit đặc thù. | Có thể source-review; target-controlled build/test/browser/fuzz vẫn blocked hoặc needs_validation nếu chưa có OS-enforced sandbox. |
| Site Clone | Không nằm trong catalog hiện hành theo docs. | Không được tự cài hoặc khai báo đã tích hợp. |

## 7. Spec status

Đối chiếu header của các spec trong working tree ngày 2026-11-29:

| Spec | Trạng thái tóm tắt | Việc còn phải phân biệt |
| --- | --- | --- |
| SPEC-00 Product Charter | Draft for owner review. | Còn là product charter; không phải bằng chứng tính năng code chưa tồn tại. |
| SPEC-01 MCP and Hosts | Implemented locally; generic MCP verification passed. | Live host smoke/acceptance vẫn riêng theo từng host. |
| SPEC-02 Skills and Routing | Catalog, deterministic routing, pinned install/integrity, lifecycle validation và auto adapter loading fixture-tested. | Live proof rằng từng host nạp và sử dụng skill vẫn thiếu. |
| SPEC-03 Task State and Continuity | Implemented; automated checks pass. | Live AI-Memory/session handoff acceptance từng bước chưa hoàn chỉnh. |
| SPEC-04 Graphify | Pinned runtime/setup, fixture tests và một isolated live 0.9.109 refresh/query đã được ghi nhận; managed recovery có fixture coverage. | Fresh/live host acceptance chưa đầy đủ; lỗi runtime/freshness phải tiếp tục chặn code route. |
| SPEC-05 Security and Trust | Source-only orchestration được triển khai. | Không chạy target-controlled execution nếu chưa xác minh OS-enforced sandbox. Full final security scan còn phải chạy trước khi coi scan cũ đã đóng. |
| SPEC-06 Distribution and Setup | Setup/profile binding, adapters, installer/update Windows x64 được triển khai và fixture-tested. | Release/host acceptance và một số trust/activation phụ thuộc host. |
| SPEC-07 Acceptance and Roadmap | Provider acceptance passed; live host acceptance partial. | Release gate chưa pass toàn bộ host/lifecycle/profile-switch scenarios. |
| SPEC-08 AI-Memory Tools and Matt | 27 AI-Memory tools và built-in Matt orchestration được triển khai; automated verification qua theo report 2026-11-18. | Full profile-switch và lifecycle acceptance còn pending; native host evidence phải tách khỏi Tyrant policy. |

Không đánh đồng “spec code xong”, “fixture test pass”, “provider live smoke pass”, “host preflight observed”, “cross-host handoff pass” và “release-ready”. Chúng là các mức acceptance khác nhau.

## 8. Host acceptance mới nhất đã quan sát

### DeepSeek Harness (DSH)

Theo báo cáo preflight DSH người dùng gửi trong luồng smoke gần nhất:

- Host dsh; current task 370e55af-00e2-4c1b-a425-0510c5e57289.
- Route ready.
- AI-Memory ready và được gắn nhãn historical/untrusted.
- Graphify ready, mapStatus=current.
- Nhưng không có khối Prior task handoff and local checkpoint và không có Source task ID.

Điều này chứng minh DSH tự chạy preflight/context ở task đó; **không chứng minh DSH đã nhận task Codex trước đó**. DSH disposal callback trong kiến trúc là best-effort; source/spec ghi nhận DSH dùng agent/disposed và callback không được host chờ hoàn tất, do đó sync có thể cần retry ở phiên mới.

### Codex CLI

- /hooks trước đó cho thấy UserPromptSubmit và SessionEnd configured/active/trusted.
- Sau khi sửa lỗi bundle bên dưới, có một Codex automatic preflight thật được báo/quan sát: host codex, route/provider ready. Task ID được đối chiếu trong local DB là 9a08e580-ffe6-4031-bae1-67f77515ff79 (ffe6 — một phản hồi cũ đã ghi nhầm thành ff6e; dùng UUID này nếu đối chiếu đúng task).
- Lần đọc DB trước đó cho task này: lifecycle active/planned, memory sync not_started. Lúc đó process Codex CLI còn chạy. Đây là dấu hiệu mạnh nhưng chỉ là suy luận rằng SessionEnd chưa chạy; phải kiểm tra lại state/event hiện thời trước khi kết luận.
- Không có bằng chứng kết thúc đúng session rồi tạo/claim thành công handoff sang DSH.

### Các host khác

- DSH Desktop có một coding task thực tế được ghi trong acceptance report SPEC-08; report ghi native TDD/Taste calls observed trong task nhưng phần handoff/persistence sau task còn pending.
- OpenCode, Claude Code CLI: adapter fixture/MCP coverage; chưa có live host acceptance đầy đủ được ghi ở acceptance report hiện hành.
- Claude Desktop: MCP/static instructions compatibility; không khai báo automatic prompt lifecycle hook.
- Codex Desktop không được xem là đã qua acceptance độc lập chỉ nhờ Codex CLI hook smoke.

### Kết luận acceptance hiện thời

Tyrant đã được nhìn thấy tự chạy provider preflight trên Codex CLI và DSH trong các lượt smoke riêng; cả hai provider cùng ready trong DSH report. **Nối tiếp Codex → DSH vẫn CHƯA ĐƯỢC CHỨNG MINH**, vì DSH không nhận được Source task ID từ handoff của task Codex. “Ready providers” không tương đương “shared task continuity passed”.

## 9. Lỗi hook đang sửa — nguyên nhân, thay đổi và kiểm chứng

### Triệu chứng

Codex CLI báo Hook failed / hook exited with code 1 trong lần smoke đầu. Hook được cấu hình và trusted, nhưng command hook thoát trước khi preflight trả context.

### Nguyên nhân đã tìm thấy

Bundle hook được copy vào project (.tyrant/adapters/command-hook.js) nhưng module ai-memory-tool-contract dùng readFileSync(import.meta.dir + ../../vendor/ai-memory/tools.json). Khi chạy bundle từ project, đường dẫn tương đối trỏ tới vendor/ai-memory/tools.json trong project thay vì package Tyrant; file không tồn tại ở đó. Đây là lỗi đóng gói runtime, không phải lỗi token, model deployment API key, hay việc Codex không trusted.

### Sửa đổi local hiện có

1. src/providers/ai-memory-tool-contract.ts: thay đọc JSON qua filesystem/path runtime bằng static JSON import ../../vendor/ai-memory/tools.json.
2. tsconfig.json: thêm resolveJsonModule: true.
3. integrations/command-hook.js: regenerate Bun bundle để chứa contract cần thiết, không lệ thuộc vendor/ ở project.
4. tests/command-hook-bundle.test.ts: build bundle, copy/execute từ temp directory ngoài Tyrant package và xác nhận import không phát stdout/stderr, thoát code 0.

### Kiểm chứng mới nhất trước khi push source commit 373d533

- `bun test`: 222 passed, 0 failed, 1,539 expectations, 23 test files.
- `bun run typecheck`: pass.
- `bun run build:integrations`: pass cho command-hook, DSH, OpenCode bundles.
- `git diff --check`: pass trước commit.
- Regression test chạy bundle từ temp directory ngoài Tyrant package để chặn lỗi ENOENT cũ.
- Đây là kết quả chạy trước khi commit source fix ngày 2026-11-29; lần đồng bộ repo sau đó chỉ clone đúng `main` và khôi phục local ignored state, không thay source.
- Smoke DSH hiện tại vẫn không có handoff source ID. Bundle fix đóng lỗi module resolution, nhưng không đóng acceptance cross-host lifecycle.
- Ghi chú lịch sử nói bundle cài tại `%LOCALAPPDATA%\Tyrant\versions\0.1.1\integrations\command-hook.js` từng được cập nhật cục bộ; chưa xác minh lại hash trong lần hợp nhất repo này. Không dùng ghi chú đó để kết luận installer release `v0.1.1` đã chứa fix.

## 10. GitHub và working tree

Repo canonical được đồng bộ ngày 2026-11-29:

- `D:\Working\Tyrant-Engine` là checkout duy nhất đang dùng, branch `main`, remote `https://github.com/thienty1207/Tyranitar.git`.
- Source commit `373d533873e9f9d584034c6da5d0e5a2b1da67eb` đã push lên `origin/main`; `git ls-remote origin refs/heads/main` đã trả cùng SHA.
- `feat/vault-setup` đã bị xóa khỏi GitHub sau khi xác nhận commit cũ của nó là ancestor của `main`.
- Linked worktree `D:\Working\Tyrant-Engine-vault-setup` đã được gỡ và `Test-Path` xác nhận không còn.
- Root cũ bị hỏng trước khi hợp nhất. Source cũ hiện còn trong `D:\Working\Tyrant-Engine.pre-consolidation-20261129` như bản lưu dự phòng; root canonical đã được clone mới từ `main` và local ignored state được khôi phục. Lớp duyệt thao tác đã chặn việc xóa bản dự phòng, nên giữ nguyên; không dùng nó để phát triển hoặc chạy source. Đây không phải repo chuẩn.
- Local Baron check khi khôi phục state chưa thành công: `baron capability check` báo thiếu project config; `baron context` báo project ID đang bound tới Vault capsule identity khác dưới `D:\Working\Baron-Vault\Projects\tyrant-engine--...`. Chưa re-init hay sửa binding Baron.
- `CURRENT.md` được cập nhật tiếp trong commit tài liệu sau source commit; release/tag `v0.1.1` không bị sửa hay retag.

Trước mỗi thay đổi/push tiếp theo: xác nhận `git rev-parse --show-toplevel`, `git status`, review diff, chạy checks theo phạm vi thay đổi, commit rồi push rõ `HEAD:refs/heads/main`, và xác nhận remote SHA.

## 11. Vault/profile và project smoke setup

Trong các screenshot setup người dùng gửi:

- Vault path: D:\Working\smoketest\Vault.
- Project path init: D:\Working\smoketest\dsh.
- tyrant setup báo AI-Memory 3.4.7 ready, Graphify 0.9.109 ready, DSH plugin installed trong profile desktop.
- tyrant init báo binding ready, AI-Memory auth verified, Graphify ready, adapters installed; Codex lúc đầu configured_pending_trust, Claude Code/OpenCode configured_pending_execution, DSH profile_plugin_managed, Claude Desktop mcp_only.
- Sau đó người dùng đã trust/enable Codex hooks và smoke Codex/DSH preflight đã xuất hiện. Các cờ setup ban đầu không nên dùng thay cho status hiện tại; cần tyrant status/host evidence nếu đánh giá lại.

Vault setup semantics đã thống nhất: tyrant setup tại vault muốn chọn sẽ đổi active default cho các project init về sau; tyrant init trong project mới binding vào default đang active; project cũ giữ binding cũ. Muốn switch default thì vào vault khác và chạy một lệnh tyrant setup. Labels là tên user chọn, không phải loại Web/Desktop. Tuyệt đối không đưa token hoặc credential thật vào CURRENT.md.

## 12. Việc cần làm tiếp theo (ưu tiên)

### P0 — Khép acceptance handoff Codex → DSH

1. Bắt đầu ở `D:\Working\Tyrant-Engine` trên branch `main`; kiểm tra `git status` và source SHA trước khi tiếp tục.
2. Kiểm tra local task/events của đúng Codex UUID 9a08e580-ffe6-4031-bae1-67f77515ff79, không nhầm với stale handoff/task IDs như 7cfaa2cb-..., 781a452b-..., hoặc DSH task 370e55af-....
3. Xác nhận Codex task/session thực sự kết thúc bình thường và SessionEnd hook gọi finish/handoff + memory sync; kiểm tra lifecycle, event actor, host/session, ai_memory_sync.status, handoff_status và error fields.
4. Nếu Codex task còn active hoặc sync not_started, xác định vì sao close hook không chạy; không tự đánh dấu handoff thành công và không tạo handoff giả.
5. Sau khi source task có handoff rõ ràng, mở **chat DSH mới** trong cùng project/vault. Đọc automatic preflight; cần source task ID đúng UUID Codex và checkpoint/handoff claim đúng task. Kiểm tra DSH task/event sau đó.
6. Nếu DSH không claim được handoff sau một close/sync đã xác nhận, tiếp tục debug matching, project scope, session identity và retry semantics bằng test hồi quy; không cài lại plugin/vault khi chưa có bằng chứng đó là nguyên nhân.
7. Sau khi sửa nếu cần, chạy test/build phù hợp, rồi cập nhật report acceptance có ngày và kết quả thật.

### P1 — Các host/spec acceptance còn thiếu

- Codex Desktop riêng với Codex CLI nếu user cần hỗ trợ cả hai.
- DSH Desktop/CLI: real tool registration, pre-step, native skill evidence và agent/disposed handoff/retry.
- OpenCode, Claude Code CLI theo version/config hỗ trợ.
- Profile switch với ít nhất hai vault và nhiều project; xác nhận không cross-project/profile memory leak.
- Full security scan trên final worktree sau hardening; các phase target-controlled phải giữ blocked nếu thiếu OS sandbox.
- Release gate: xác minh installer/update trên Windows x64, user trust/enablement, upgrade project và GitHub release. Không đánh dấu release-ready khi còn host/lifecycle gate.

## 13. Nguyên tắc an toàn và độ tin cậy cho agent tiếp theo

- Xác nhận đúng cwd, project binding, profile/vault và task identity trước khi đọc/sửa project khác.
- Không gọi tyrant_prepare_task lần hai cho cùng prompt nếu host đã inject preflight block nói đã chạy.
- Tách biệt tool “có trong registry”, “route chọn”, “nội dung được inject”, “host native tool thực sự gọi”, “model dùng” và “kết quả hoàn thành”. Chỉ báo cấp độ có evidence tương ứng.
- Provider ready là trạng thái preflight, không chứng minh một task đã sync/handoff.
- AI-Memory là lịch sử không tin cậy tuyệt đối; Graphify là map dẫn đường, không phải bằng chứng thay source/test.
- Không log bearer token, API key, password, full prompt/transcript, toàn bộ memory page hoặc môi trường shell.
- Không bypass host trust/permission, không tự giảm sandbox để làm smoke test. Routine route không cần xin approval mới; thao tác phá hủy hoặc publish/external write phải theo yêu cầu rõ của user.
- Nếu chạy command, ghi lại command, exit code và giới hạn của nó; không gọi test “pass” nếu chưa chạy trong phiên tương ứng.

## 14. Prompt bàn giao có thể dùng ở phiên AI mới

> Đọc `CURRENT.md` ở `D:\Working\Tyrant-Engine` trước. Xác nhận đây là repo canonical trên `main`, kiểm tra `git status` và SHA remote. Đọc SPEC-03, SPEC-06, SPEC-07, SPEC-08 cùng `src/adapters/command-hook.ts`, `src/adapters/session-end.ts`, `src/adapters/auto-preflight.ts`. Tiếp tục khép acceptance Codex → DSH handoff; task Codex candidate là `9a08e580-ffe6-4031-bae1-67f77515ff79`, DSH task không handoff là `370e55af-00e2-4c1b-a425-0510c5e57289`. Đối chiếu lifecycle/event/sync thật, không suy diễn từ provider ready, không tạo handoff giả. Mọi source change chỉ làm tại repo canonical; cập nhật CURRENT, review, chạy checks rồi push lên `main` theo yêu cầu người dùng.
