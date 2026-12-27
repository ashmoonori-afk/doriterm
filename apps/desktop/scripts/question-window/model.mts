// A pretend model: answers every agent with one question tool call. Dials nobody. CASES by a word in the person's message.
const long =
  "아주 긴 한국어 선택지입니다. 이 선택지는 좁은 창에서 여러 줄로 접혀야 하고, 접힌 뒤에도 상자 선이 어긋나지 않아야 합니다";
const Q: Record<string, object[]> = {
  plain: [
    {
      question: "Which database should the migration target?",
      header: "Database",
      multiSelect: false,
      options: [
        { label: "Postgres", description: "The production database" },
        { label: "SQLite", description: "The local test database" },
        { label: "Both", description: "Write one migration per database" },
      ],
    },
  ],
  korean: [
    {
      question: "어느 데이터베이스를 대상으로 마이그레이션을 만들까요? 운영 데이터베이스를 바꾸면 되돌리기 어렵습니다.",
      header: "데이터베이스",
      multiSelect: false,
      options: [
        { label: "운영 Postgres", description: long },
        { label: "로컬 SQLite 테스트용", description: "로컬에서만 쓰는 테스트 데이터베이스" },
        { label: "둘 다", description: "데이터베이스마다 마이그레이션을 하나씩 작성" },
      ],
    },
  ],
  long: [
    {
      question:
        "The migration touches four tables, two of which are written by a job that runs every minute, so it can either take a short lock now, run in batches over the night, or wait for the next maintenance window. Which one should it be, given that the release goes out tomorrow morning?",
      header: "Migration",
      multiSelect: false,
      options: [
        {
          label: "Take a short lock now and finish the whole migration in one go",
          description:
            "About forty seconds during which the job waits; simplest to reason about, and the release can go out tomorrow as planned",
        },
        {
          label: "Run in batches over the night",
          description: "No lock longer than a second; needs a second release to drop the old columns",
        },
        { label: "Wait for the maintenance window", description: "Next one is in nine days" },
        { label: "Do not migrate", description: "Keep both layouts and read whichever is there" },
      ],
    },
  ],
  code: [
    {
      question: "Which signature should the helper have?",
      header: "Signature",
      multiSelect: false,
      options: [
        {
          label: "Promise",
          description: "async",
          preview:
            "async function read(path: string): Promise<string> {\n  const file = await open(path);\n  return file.text(); // 한국어 주석도 있습니다\n}",
        },
        {
          label: "Callback",
          description: "old style",
          preview:
            "function read(path: string, done: (error: Error | null, text?: string) => void): void {\n  open(path).then((file) => done(null, file.text()), done);\n}",
        },
      ],
    },
  ],
  many: [
    {
      question: "질문 1: 이 저장소에서 다음으로 무엇을 할까요? What comes next in this repository?",
      header: "질문 1",
      multiSelect: false,
      options: [
        { label: "선택 1-1 이름이 조금 긴 선택지 number 1", description: long + " (1-1)" },
        { label: "선택 1-2 이름이 조금 긴 선택지 number 2", description: long + " (1-2)" },
        { label: "선택 1-3 이름이 조금 긴 선택지 number 3", description: long + " (1-3)" },
        { label: "선택 1-4 이름이 조금 긴 선택지 number 4", description: long + " (1-4)" },
      ],
    },
    {
      question: "질문 2: 이 저장소에서 다음으로 무엇을 할까요? What comes next in this repository?",
      header: "질문 2",
      multiSelect: true,
      options: [
        { label: "선택 2-1 이름이 조금 긴 선택지 number 1", description: long + " (2-1)" },
        { label: "선택 2-2 이름이 조금 긴 선택지 number 2", description: long + " (2-2)" },
        { label: "선택 2-3 이름이 조금 긴 선택지 number 3", description: long + " (2-3)" },
        { label: "선택 2-4 이름이 조금 긴 선택지 number 4", description: long + " (2-4)" },
      ],
    },
    {
      question: "질문 3: 이 저장소에서 다음으로 무엇을 할까요? What comes next in this repository?",
      header: "질문 3",
      multiSelect: false,
      options: [
        { label: "선택 3-1 이름이 조금 긴 선택지 number 1", description: long + " (3-1)" },
        { label: "선택 3-2 이름이 조금 긴 선택지 number 2", description: long + " (3-2)" },
        { label: "선택 3-3 이름이 조금 긴 선택지 number 3", description: long + " (3-3)" },
        { label: "선택 3-4 이름이 조금 긴 선택지 number 4", description: long + " (3-4)" },
      ],
    },
    {
      question: "질문 4: 이 저장소에서 다음으로 무엇을 할까요? What comes next in this repository?",
      header: "질문 4",
      multiSelect: true,
      options: [
        { label: "선택 4-1 이름이 조금 긴 선택지 number 1", description: long + " (4-1)" },
        { label: "선택 4-2 이름이 조금 긴 선택지 number 2", description: long + " (4-2)" },
        { label: "선택 4-3 이름이 조금 긴 선택지 number 3", description: long + " (4-3)" },
        { label: "선택 4-4 이름이 조금 긴 선택지 number 4", description: long + " (4-4)" },
      ],
    },
  ],
  steps: [
    {
      question: "Which runtime should the service use?",
      header: "Runtime",
      multiSelect: false,
      options: [
        { label: "Bun", description: "Bun 1.5" },
        { label: "Node", description: "Node 24" },
      ],
    },
    {
      question: "어디에 배포할까요?",
      header: "배포",
      multiSelect: false,
      options: [
        { label: "Fly", description: "가까운 지역" },
        { label: "Workers", description: "엣지" },
      ],
    },
    {
      question: "Which checks should CI run?",
      header: "Checks",
      multiSelect: true,
      options: [
        { label: "Lint", description: "oxlint" },
        { label: "타입 검사", description: "tsc -b" },
        { label: "Unit tests", description: "bun test" },
      ],
    },
  ],
};
interface Asked {
  readonly model?: string;
  readonly stream?: boolean;
  readonly messages?: unknown;
  readonly input?: unknown;
  readonly tools?: readonly { readonly name?: string; readonly function?: { readonly name?: string } }[];
}
const pick = (text: string) => Object.keys(Q).findLast((name) => text.includes("case-" + name)) ?? "plain";
const port = Number(process.env["PORT"] ?? 19701);
Bun.serve({
  port,
  hostname: "127.0.0.1",
  idleTimeout: 120,
  async fetch(request) {
    const url = new URL(request.url);
    const body: Asked = request.method === "POST" ? await request.json().catch(() => ({})) : {};
    const all = JSON.stringify(body.messages ?? body.input ?? "");
    const tools = (body.tools ?? []).map((t) => t.name ?? t.function?.name).filter((name) => name !== undefined);
    console.log(
      new Date().toISOString().slice(11, 19),
      request.method,
      url.pathname,
      body.model ?? "",
      "tools",
      tools.length,
      tools.filter((t: string) => /ask|question/i.test(t)).join(),
    );
    if (url.pathname.endsWith("/count_tokens")) return Response.json({ input_tokens: 10 });
    const ask = tools.find((t: string) => /ask_?user|question/i.test(t));
    const answered = /tool_result|function_call_output|"role":"tool"/.test(all.slice(all.lastIndexOf("case-")));
    if (url.pathname.endsWith("/messages")) {
      const perm = all.includes("case-perm");
      const use = (ask !== undefined || perm) && !answered && tools.length > 0;
      const input: object = perm
        ? {
            command: "rm -rf build && bun run build --target=production --outdir dist/release-candidate # 한국어 주석",
            description: "Rebuild the release output from scratch",
          }
        : { questions: Q[pick(all)] };
      const events: { type: string; [field: string]: unknown }[] = [
        {
          type: "message_start",
          message: {
            id: "msg_1",
            type: "message",
            role: "assistant",
            model: body.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 1 },
          },
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "text_delta",
            text: use ? "I need one decision before I go on. 진행하기 전에 하나만 정해 주세요." : "Done.",
          },
        },
        { type: "content_block_stop", index: 0 },
      ];
      if (use)
        events.push(
          {
            type: "content_block_start",
            index: 1,
            content_block: { type: "tool_use", id: "toolu_1", name: perm ? "Bash" : ask, input: {} },
          },
          {
            type: "content_block_delta",
            index: 1,
            delta: {
              type: "input_json_delta",
              partial_json: JSON.stringify(
                (!perm && ask === "ask_user_question") ||
                  (ask === "AskUserQuestion" && tools.includes("ask_user_question"))
                  ? { ...input, waitForAnswer: true }
                  : input,
              ),
            },
          },
          { type: "content_block_stop", index: 1 },
        );
      events.push(
        {
          type: "message_delta",
          delta: { stop_reason: use ? "tool_use" : "end_turn", stop_sequence: null },
          usage: { output_tokens: 20 },
        },
        { type: "message_stop" },
      );
      if (body.stream !== true)
        return Response.json({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: body.model,
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      return new Response(events.map((e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n").join(""), {
        headers: { "content-type": "text/event-stream" },
      });
    }
    return Response.json({});
  },
});
console.log("ready", port);
