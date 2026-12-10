import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import http, { apiError } from "@/utils/api";
import { PageHead, StatusPill, Empty } from "@/components/bits";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Loader2, Plus, ArrowUp, ArrowDown, Pencil, Rocket, Lock,
  Trash2, XCircle, Upload, BookOpen, Download, Copy, Check,
} from "lucide-react";

const LANGS = [
  { id: "javascript", label: "JavaScript (Node.js)" },
  { id: "python", label: "Python" },
  { id: "c", label: "C (GCC)" },
  { id: "cpp", label: "C++ (G++)" },
  { id: "java", label: "Java (17)" },
];

const SAMPLE_JSON = JSON.stringify(
  [
    {
      type: "mcq",
      text: "What is the time complexity of binary search?",
      marks: 5,
      negativeMarks: 1,
      options: ["O(n)", "O(log n)", "O(n log n)", "O(1)"],
      correctIndex: 1,
      tags: ["algorithms", "search"],
      difficulty: "easy",
    },
  ],
  null,
  2
);

const SAMPLE_CSV = [
  "type,text,marks,negativeMarks,options,correctIndex,tags,difficulty",
  '"mcq","What is 2 + 2?",5,0,"3|4|5|6",1,"math,basics","easy"',
].join("\n");

function QuestionForm({ examId, type, question, defaultNegative = 0, sections = [], onDone }) {
  const [f, setF] = useState(
    question || {
      text: "", marks: 5, negativeMarks: type === "mcq" || type === "aptitude" ? defaultNegative : 0, section: 0, options: ["", "", "", ""], correctIndex: 0,
      problem: { statement: "", inputFormat: "", outputFormat: "", constraints: "", examples: [{ input: "", output: "" }], languages: ["javascript", "python", "c", "cpp", "java"], timeLimitSeconds: 5 },
      testCases: [{ input: "", output: "" }], modelAnswer: "",
    }
  );
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setP = (k, v) => setF((x) => ({ ...x, problem: { ...x.problem, [k]: v } }));

  const save = async () => {
    setBusy(true);
    try {
      const payload = { type, ...f, options: (f.options || []).map((o) => String(o).trim()).filter(Boolean) };
      if (question) await http.put(`/exams/${examId}/questions/${question._id}`, payload);
      else await http.post(`/exams/${examId}/questions`, payload);
      toast.success(question ? "Question updated" : "Question added");
      onDone(true);
    } catch (e) {
      toast.error(apiError(e));
      onDone(false);
    } finally {
      setBusy(false);
    }
  };

  const inputCls = "w-full rounded-lg border bg-card px-3 py-2 text-sm outline-none focus:ring-2 ring-primary";
  return (
    <div className="space-y-4" data-testid="question-form">
      <div>
        <Label>Question text *</Label>
        <textarea data-testid="question-text-input" rows={3} className={`${inputCls} mt-1.5`} value={f.text} onChange={(e) => set("text", e.target.value)} />
      </div>
      {sections.length > 0 && (
        <div>
          <Label>Section</Label>
          <select className={`${inputCls} mt-1.5`} value={f.section ?? 0} onChange={(e) => set("section", Number(e.target.value))}>
            {sections.map((s, idx) => (
              <option key={idx} value={idx}>{s.name}{s.timeLimitMinutes ? ` (${s.timeLimitMinutes} min)` : ""}</option>
            ))}
          </select>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Marks *</Label>
          <input data-testid="question-marks-input" type="number" min={1} max={100} className={`${inputCls} mt-1.5`} value={f.marks} onChange={(e) => set("marks", e.target.value)} />
        </div>
        <div>
          <Label>Negative marks</Label>
          <input data-testid="question-negative-input" type="number" min={0} className={`${inputCls} mt-1.5`} value={f.negativeMarks || 0} onChange={(e) => set("negativeMarks", e.target.value)} />
        </div>
      </div>

      {(type === "mcq" || type === "aptitude") && (
        <div>
          <Label>Answer options * (mark the correct one)</Label>
          <RadioGroup value={String(f.correctIndex)} onValueChange={(v) => set("correctIndex", Number(v))} className="mt-2 space-y-2" data-testid="mcq-options-group">
            {f.options.map((opt, i) => (
              <div key={i} className="flex items-center gap-2">
                <RadioGroupItem value={String(i)} data-testid={`correct-option-radio-${i}`} />
                <input data-testid={`option-input-${i}`} placeholder={`Option ${i + 1}`} className={inputCls} value={opt} onChange={(e) => set("options", f.options.map((o, j) => (j === i ? e.target.value : o)))} />
                {f.options.length > 2 && <Button variant="ghost" size="icon" data-testid={`option-remove-${i}`} onClick={() => set("options", f.options.filter((_, j) => j !== i))}>×</Button>}
              </div>
            ))}
          </RadioGroup>
          {f.options.length < 6 && <Button variant="outline" size="sm" className="mt-2" data-testid="add-option-button" onClick={() => set("options", [...f.options, ""])}>+ Add option</Button>}
        </div>
      )}

      {type === "coding" && (
        <>
          <div>
            <Label>Problem statement *</Label>
            <textarea data-testid="problem-statement-input" rows={4} className={`${inputCls} mt-1.5`} value={f.problem?.statement || ""} onChange={(e) => setP("statement", e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Input format</Label><input data-testid="problem-input-format" className={`${inputCls} mt-1.5`} value={f.problem?.inputFormat || ""} onChange={(e) => setP("inputFormat", e.target.value)} /></div>
            <div><Label>Output format</Label><input data-testid="problem-output-format" className={`${inputCls} mt-1.5`} value={f.problem?.outputFormat || ""} onChange={(e) => setP("outputFormat", e.target.value)} /></div>
          </div>
          <div><Label>Constraints</Label><input data-testid="problem-constraints" className={`${inputCls}`} value={f.problem?.constraints || ""} onChange={(e) => setP("constraints", e.target.value)} /></div>
          <div>
            <Label>Example(s) * (supports multi-line stdin &amp; stdout)</Label>
            {f.problem?.examples?.map((ex, i) => (
              <div key={i} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <textarea rows={2} data-testid={`example-input-${i}`} placeholder="Example stdin (leave blank if none)" className={`${inputCls} font-mono text-xs`} value={ex.input} onChange={(e) => setP("examples", f.problem.examples.map((x, j) => (j === i ? { ...x, input: e.target.value } : x)))} />
                <div className="flex gap-1">
                  <textarea rows={2} data-testid={`example-output-${i}`} placeholder="Expected stdout *" className={`${inputCls} font-mono text-xs`} value={ex.output} onChange={(e) => setP("examples", f.problem.examples.map((x, j) => (j === i ? { ...x, output: e.target.value } : x)))} />
                  {f.problem.examples.length > 1 && (
                    <Button type="button" variant="ghost" size="icon" onClick={() => setP("examples", f.problem.examples.filter((_, j) => j !== i))}>×</Button>
                  )}
                </div>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" className="mt-2" data-testid="add-example-button" onClick={() => setP("examples", [...(f.problem?.examples || []), { input: "", output: "" }])}>+ Add example</Button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label>Languages *</Label>
              <div className="mt-2 flex flex-wrap gap-3">
                {LANGS.map((l) => (
                  <label key={l.id} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={(f.problem?.languages || []).includes(l.id)} onCheckedChange={(v) => setP("languages", v ? [...new Set([...(f.problem?.languages || []), l.id])] : (f.problem?.languages || []).filter((x) => x !== l.id))} data-testid={`language-checkbox-${l.id}`} />
                    {l.label}
                  </label>
                ))}
              </div>
            </div>
            <div>
              <Label>Time limit per test case (sec)</Label>
              <input type="number" min={1} max={15} className={`${inputCls} mt-1.5`} value={f.problem?.timeLimitSeconds || 5} onChange={(e) => setP("timeLimitSeconds", Number(e.target.value))} />
            </div>
          </div>
          <div>
            <Label>Hidden test cases * (supports multi-line stdin &amp; stdout)</Label>
            {f.testCases?.map((tc, i) => (
              <div key={i} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <textarea rows={2} data-testid={`testcase-input-${i}`} placeholder="Test stdin (leave blank if none)" className={`${inputCls} font-mono text-xs`} value={tc.input} onChange={(e) => set("testCases", f.testCases.map((x, j) => (j === i ? { ...x, input: e.target.value } : x)))} />
                <div className="flex gap-1">
                  <textarea rows={2} data-testid={`testcase-output-${i}`} placeholder="Expected stdout *" className={`${inputCls} font-mono text-xs`} value={tc.output} onChange={(e) => set("testCases", f.testCases.map((x, j) => (j === i ? { ...x, output: e.target.value } : x)))} />
                  {f.testCases.length > 1 && (
                    <Button type="button" variant="ghost" size="icon" onClick={() => set("testCases", f.testCases.filter((_, j) => j !== i))}>×</Button>
                  )}
                </div>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" className="mt-2" data-testid="add-testcase-button" onClick={() => set("testCases", [...(f.testCases || []), { input: "", output: "" }])}>+ Add test case</Button>
          </div>
        </>
      )}

      {type === "descriptive" && (
        <div>
          <Label>Model answer (visible to reviewers only)</Label>
          <textarea data-testid="model-answer-input" rows={3} className={`${inputCls} mt-1.5`} value={f.modelAnswer || ""} onChange={(e) => set("modelAnswer", e.target.value)} />
        </div>
      )}

      <div className="flex gap-2 pt-2">
        <Button onClick={save} disabled={busy} data-testid="question-save-button" className="gap-2">{busy && <Loader2 className="h-4 w-4 animate-spin" />} {question ? "Save question" : "Add question"}</Button>
        <Button variant="outline" onClick={() => onDone(false)} data-testid="question-cancel-button">Cancel</Button>
      </div>
    </div>
  );
}

function BulkImportDialog({ examId, open, onOpenChange, onSuccess }) {
  const [format, setFormat] = useState("json");
  const [content, setContent] = useState("");
  const [addToBank, setAddToBank] = useState(true);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState(null);
  const fileInputRef = useRef(null);

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      setContent(String(evt.target?.result || ""));
      setFormat(file.name.endsWith(".csv") ? "csv" : "json");
    };
    reader.readAsText(file);
  };

  const downloadSample = (type) => {
    const blob = new Blob([type === "csv" ? SAMPLE_CSV : SAMPLE_JSON], { type: type === "csv" ? "text/csv" : "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sample-questions.${type}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const submit = async () => {
    if (!content.trim()) {
      toast.error("Provide import content or upload a file");
      return;
    }
    setBusy(true);
    try {
      const { data } = await http.post(`/exams/${examId}/questions/bulk-import`, { format, content, addToBank });
      setResults(data.results);
      if (data.results.created > 0) {
        toast.success(`Imported ${data.results.created} question(s)`);
        onSuccess();
      }
      if (data.results.failed > 0) {
        toast.warning(`${data.results.failed} row(s) failed`);
      }
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) setResults(null); onOpenChange(v); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Upload className="h-5 w-5" /> Bulk Import Questions</DialogTitle>
        </DialogHeader>
        {!results ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <select value={format} onChange={(e) => setFormat(e.target.value)} className="rounded-lg border bg-card px-3 py-1.5 text-sm" data-testid="bulk-format-select">
                <option value="json">JSON</option>
                <option value="csv">CSV</option>
              </select>
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} className="gap-1.5">
                  <Upload className="h-3.5 w-3.5" /> Choose file
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => downloadSample(format)} className="gap-1.5">
                  <Download className="h-3.5 w-3.5" /> Sample
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => { navigator.clipboard?.writeText(format === "csv" ? SAMPLE_CSV : SAMPLE_JSON); toast.success("Copied"); }} className="gap-1.5">
                  <Copy className="h-3.5 w-3.5" /> Copy sample
                </Button>
              </div>
              <input ref={fileInputRef} type="file" accept=".json,.csv" onChange={handleFileUpload} className="hidden" />
            </div>
            <textarea
              rows={10}
              data-testid="bulk-import-textarea"
              className="w-full rounded-lg border bg-card p-3 font-mono text-xs"
              placeholder={format === "csv" ? "Paste CSV rows here..." : "Paste JSON array of questions here..."}
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={addToBank} onCheckedChange={(v) => setAddToBank(Boolean(v))} />
              Also save imported questions to company question bank for reuse
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={submit} disabled={busy} data-testid="bulk-import-submit" className="gap-2">
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} Import questions
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              <Check className="h-5 w-5 text-emerald-600" />
              <span>{results.created} created · {results.bankAdded} added to bank · {results.failed} failed</span>
            </div>
            {results.errors?.length > 0 && (
              <ul className="space-y-1 rounded-lg border border-destructive/20 bg-destructive/5 p-3 text-xs text-destructive">
                {results.errors.slice(0, 10).map((e, i) => <li key={i}>Row {e.row}: {e.error}</li>)}
              </ul>
            )}
            <div className="flex justify-end">
              <Button onClick={() => { setResults(null); setContent(""); onOpenChange(false); }}>Done</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function QuestionBankDialog({ examId, open, onOpenChange, onSuccess }) {
  const [bank, setBank] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadBank = useCallback(() => {
    if (!open) return;
    setLoading(true);
    const params = new URLSearchParams({ limit: "50" });
    if (search.trim()) params.set("search", search.trim());
    http.get(`/question-bank?${params.toString()}`)
      .then(({ data }) => setBank(data.questions || []))
      .catch((e) => toast.error(apiError(e)))
      .finally(() => setLoading(false));
  }, [open, search]);

  useEffect(() => { loadBank(); }, [loadBank]);

  const addSelected = async () => {
    if (selectedIds.length === 0 || busy) return;
    setBusy(true);
    try {
      const { data } = await http.post(`/exams/${examId}/questions/from-bank`, { bankQuestionIds: selectedIds });
      toast.success(`Added ${data.results.added} question(s) from bank`);
      setSelectedIds([]);
      onSuccess();
      onOpenChange(false);
    } catch (e) {
      toast.error(apiError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><BookOpen className="h-5 w-5" /> Company Question Bank</DialogTitle>
        </DialogHeader>
        <input
          type="search"
          placeholder="Search bank by text or tag…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-lg border px-3 py-2 text-sm"
        />
        {loading ? (
          <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>
        ) : bank.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">No saved bank questions yet. Use Bulk Import or save questions from an exam.</p>
        ) : (
          <div className="space-y-2">
            {bank.map((q) => (
              <label key={q._id} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-xs hover:bg-muted/40">
                <Checkbox
                  checked={selectedIds.includes(q._id)}
                  onCheckedChange={(v) => setSelectedIds((prev) => (v ? [...prev, q._id] : prev.filter((id) => id !== q._id)))}
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-foreground">{q.text}</p>
                  <p className="mt-0.5 text-muted-foreground uppercase">{q.type} · {q.marks} marks {q.tags?.length ? `· ${q.tags.join(", ")}` : ""}</p>
                </div>
              </label>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2 border-t pt-3">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          <Button onClick={addSelected} disabled={selectedIds.length === 0 || busy}>
            Add {selectedIds.length || ""} selected to exam
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default function ExamQuestions() {
  const { examId } = useParams();
  const navigate = useNavigate();
  const [exam, setExam] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bankOpen, setBankOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [activeTab, setActiveTab] = useState(null);

  const load = useCallback(() => {
    http.get(`/exams/${examId}`).then(({ data }) => setExam(data.exam)).catch((e) => toast.error(apiError(e)));
    http.get(`/exams/${examId}/questions`).then(({ data }) => setQuestions(data.questions)).catch((e) => toast.error(apiError(e)));
  }, [examId]);
  useEffect(load, [load]);

  if (!exam) return <p className="py-16 text-center text-sm text-muted-foreground" data-testid="questions-loading">Loading examination…</p>;

  const locked = exam.status === "published" || exam.status === "closed";

  const publish = async () => {
    try {
      await http.post(`/exams/${examId}/publish`);
      toast.success("Examination published — you can now invite candidates");
      load();
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const closeExam = async () => {
    try {
      await http.post(`/exams/${examId}/close`);
      toast.success("Examination closed");
      load();
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const deleteExam = async () => {
    try {
      await http.delete(`/exams/${examId}`);
      toast.success("Draft examination deleted");
      navigate("/hr");
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const saveQuestionToBank = async (qid) => {
    try {
      const { data } = await http.post(`/exams/${examId}/questions/to-bank`, { questionIds: [qid] });
      toast.success(data.added > 0 ? "Saved to company question bank" : "Already in question bank");
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const remove = async (id) => {
    try {
      await http.delete(`/exams/${examId}/questions/${id}`);
      toast.success("Question removed");
      load();
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const move = async (index, dir) => {
    const ids = questions.map((q) => q._id);
    const j = index + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j], ids[index]];
    try {
      await http.put(`/exams/${examId}/questions/reorder`, { orderedIds: ids });
      load();
    } catch (e) {
      toast.error(apiError(e));
    }
  };

  const openEditor = (type, question = null) => {
    if (locked) {
      toast.error("This examination is locked — editing is only available in draft status.");
      return;
    }
    setEditing({ type, question });
    setDialogOpen(true);
  };

  const types = exam.questionTypes;
  const questionsFor = (t) => questions.filter((q) => q.type === t);

  return (
    <div data-testid="exam-questions-page">
      <PageHead
        title={exam.title}
        subtitle={`${exam.jobRole} · ${exam.totalMarks} marks · ${exam.durationMinutes} min · pattern: ${types.join(", ")}`}
        right={
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={exam.status} />
            {exam.status !== "closed" && (
              <Button variant="outline" size="sm" onClick={() => navigate(`/hr/exams/${examId}/edit`)} data-testid="edit-exam-details-button" className="gap-1.5">
                <Pencil className="h-3.5 w-3.5" /> Edit exam
              </Button>
            )}
            {exam.status === "draft" && (
              <>
                <Button variant="outline" size="sm" onClick={() => setBulkOpen(true)} data-testid="open-bulk-import-button" className="gap-1.5">
                  <Upload className="h-3.5 w-3.5" /> Bulk Import
                </Button>
                <Button variant="outline" size="sm" onClick={() => setBankOpen(true)} data-testid="open-question-bank-button" className="gap-1.5">
                  <BookOpen className="h-3.5 w-3.5" /> Bank
                </Button>
                <Button onClick={publish} data-testid="publish-exam-button" className="gap-2"><Rocket className="h-4 w-4" /> Publish</Button>
                <Button variant="outline" size="sm" onClick={deleteExam} data-testid="delete-draft-button" className="gap-1.5 text-destructive hover:bg-red-50">
                  <Trash2 className="h-3.5 w-3.5" /> Delete draft
                </Button>
              </>
            )}
            {exam.status === "published" && (
              <>
                <Button variant="outline" onClick={() => navigate(`/hr/exams/${examId}/invitations`)} data-testid="go-invite-button">Invite candidates</Button>
                <Button variant="outline" size="sm" onClick={closeExam} data-testid="close-exam-button" className="gap-1.5 border-amber-200 text-amber-800 hover:bg-amber-50">
                  <XCircle className="h-3.5 w-3.5" /> Close exam
                </Button>
              </>
            )}
          </div>
        }
      />
      {locked && (
        <div className="mb-6 flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900" data-testid="published-lock-note">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" />
          This examination is {exam.status}. Questions are read-only to protect the paper.
        </div>
      )}

      <Tabs value={activeTab || types[0]} onValueChange={setActiveTab} data-testid="question-type-tabs">
        <TabsList>
          {types.map((t) => (
            <TabsTrigger key={t} value={t} data-testid={`tab-${t}`}>
              {t.toUpperCase()} ({questionsFor(t).length})
            </TabsTrigger>
          ))}
        </TabsList>
        {types.map((t) => (
          <TabsContent key={t} value={t} className="mt-6">
            <div className="mb-4 flex justify-end">
              <Button onClick={() => openEditor(t)} data-testid={`add-question-${t}`} className="gap-2"><Plus className="h-4 w-4" /> Add {t} question</Button>
            </div>
            {questionsFor(t).length === 0 ? (
              <Empty title={`No ${t} questions yet`} hint={`Add at least one ${t} question — publishing requires every selected type to have a question.`} />
            ) : (
              <div className="space-y-3">
                {questionsFor(t).map((q, i) => (
                  <div key={q._id} data-testid={`question-card-${q._id}`} className="rounded-xl border bg-card p-5">
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1">
                        <p className="font-medium">{i + 1}. {q.text}</p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {q.marks} marks{q.negativeMarks ? ` · -${q.negativeMarks} negative` : ""} · {q.options ? `${q.options.length} options` : ""}{q.testCases ? `${q.testCases.length} hidden test case(s)` : ""}
                        </p>
                      </div>
                      <div className="flex gap-1">
                        {!locked && <Button variant="ghost" size="icon" title="Save to question bank" onClick={() => saveQuestionToBank(q._id)}><BookOpen className="h-4 w-4" /></Button>}
                        <Button variant="ghost" size="icon" data-testid={`question-up-${q._id}`} onClick={() => move(questions.indexOf(q), -1)}><ArrowUp className="h-4 w-4" /></Button>
                        <Button variant="ghost" size="icon" data-testid={`question-down-${q._id}`} onClick={() => move(questions.indexOf(q), 1)}><ArrowDown className="h-4 w-4" /></Button>
                        <Button variant="ghost" size="icon" data-testid={`question-edit-${q._id}`} onClick={() => openEditor(q.type, q)}><Pencil className="h-4 w-4" /></Button>
                        {!locked && <Button variant="ghost" size="icon" data-testid={`question-delete-${q._id}`} onClick={() => remove(q._id)}>×</Button>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>
        ))}
      </Tabs>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle data-testid="question-dialog-title">{editing?.question ? "Edit" : "Add"} {editing?.type} question</DialogTitle>
          </DialogHeader>
          {editing && (
            <QuestionForm
              examId={examId}
              type={editing.type}
              question={editing.question}
              defaultNegative={exam.negativeMarking?.enabled ? exam.negativeMarking.defaultNegative : 0}
              sections={exam.sections || []}
              onDone={(saved) => { setDialogOpen(false); if (saved) load(); }}
            />
          )}
        </DialogContent>
      </Dialog>

      <BulkImportDialog examId={examId} open={bulkOpen} onOpenChange={setBulkOpen} onSuccess={load} />
      <QuestionBankDialog examId={examId} open={bankOpen} onOpenChange={setBankOpen} onSuccess={load} />
    </div>
  );
}
