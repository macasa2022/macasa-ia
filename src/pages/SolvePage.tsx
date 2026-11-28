import AppLayout from "@/components/AppLayout";
import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Calculator, Upload, BookOpen, Atom, FlaskConical, Sparkles, Loader2, Brain, Lightbulb, GraduationCap, Dumbbell, Eye, RotateCcw, Bookmark, CalendarPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { solveExercise } from "@/lib/ai-stream";
import { useAuth } from "@/contexts/AuthContext";
import { useUsageLimit } from "@/hooks/use-usage-limit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertTriangle, Clock } from "lucide-react";
import AnalysisSummaryCard from "@/components/solve/AnalysisSummaryCard";
import StrategyThinkingCard from "@/components/solve/StrategyThinkingCard";
import StepByStepSolution from "@/components/solve/StepByStepSolution";
import ValidationSummaryCard from "@/components/solve/ValidationSummaryCard";
import PracticeNextCard from "@/components/solve/PracticeNextCard";
import HintInteractionCard from "@/components/solve/HintInteractionCard";
import ProfessorModeBlock from "@/components/solve/ProfessorModeBlock";
import { getPrimarySubject, normalizeSubjectName } from "@/lib/subjects";
import { saveAttempt } from "@/lib/attempts";
import { fileToCompressedDataUrl } from "@/lib/image";
import { useQueryClient } from "@tanstack/react-query";

import { MathText } from "@/components/MathText";
import { recuperarJson } from "@/lib/texto-ia";
const subjects = [
  { id: "Matemática", icon: BookOpen, color: "text-blue-600 dark:text-blue-400" },
  { id: "Física", icon: Atom, color: "text-emerald-600 dark:text-emerald-400" },
  { id: "Química", icon: FlaskConical, color: "text-purple-600 dark:text-purple-400" },
];

const years = ["7º ano", "8º ano", "9º ano", "10º ano", "11º ano", "12º ano"];

const modes = [
  { id: "solve_resolve", label: "Resolver", icon: Calculator, desc: "Resolução completa passo a passo" },
  { id: "solve_explain", label: "Explicar", icon: Eye, desc: "Foco na compreensão e aprendizagem" },
  { id: "solve_hint", label: "Pista", icon: Lightbulb, desc: "Orientação sem dar a resposta" },
  { id: "solve_training", label: "Treino", icon: Dumbbell, desc: "Pratica passo a passo" },
  { id: "solve_professor", label: "Professor", icon: GraduationCap, desc: "Explicação académica e rigorosa" },
];

const exampleExercises = [
  { subject: "Matemática", text: "Resolve a equação 3x + 5 = 20" },
  { subject: "Matemática", text: "Determina a área de um triângulo com base 8 cm e altura 5 cm" },
  { subject: "Física", text: "Um carro acelera de 0 a 20 m/s em 5 segundos. Calcula a aceleração." },
  { subject: "Física", text: "Determina a força resultante sobre um corpo de 10 kg com aceleração de 2 m/s²." },
  { subject: "Química", text: "Calcula a massa molar da água (H₂O)." },
  { subject: "Química", text: "Balanceia a equação: H₂ + O₂ → H₂O" },
];

const loadingSteps = [
  "A identificar o tema…",
  "A interpretar o enunciado…",
  "A organizar a melhor estratégia…",
  "A preparar explicação passo a passo…",
];

type SolveResult = {
  analysis?: any;
  strategy?: any;
  solution?: any;
  practice?: any;
};

const safeJoin = (value: unknown) => (
  Array.isArray(value)
    ? value
        .map((item) => {
          if (typeof item === "string") return item;
          if (typeof item === "number" || typeof item === "boolean") return String(item);
          return "";
        })
        .filter(Boolean)
        .join("; ")
    : ""
);

export default function SolvePage() {
  const { user, profile, isAdmin, isPremium, loading: authLoading } = useAuth();
  const queryClient = useQueryClient();
  const { isOnCooldown, isLimited, showWarning, remaining, recordQuestion, getCooldownTimeLeft } = useUsageLimit();
  
  // For free non-admin users, lock to their enrolled discipline.
  // Filter the profile's subjects against the canonical list (handles legacy profiles
  // with multiple/invalid entries) and pick the first valid one.
  const isFreeUser = !isAdmin && !isPremium;
  const enrolledSubject = isFreeUser
    ? (getPrimarySubject(profile?.disciplinas_favoritas) ?? (profile ? "__none__" : null))
    : null;

  const noSubjectAccess = enrolledSubject === "__none__" && !authLoading;
  const visibleSubjects = enrolledSubject && enrolledSubject !== "__none__"
    ? subjects.filter(s => s.id === enrolledSubject)
    : enrolledSubject === "__none__" ? [] : subjects;

  const [exercise, setExercise] = useState("");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [subject, setSubject] = useState(enrolledSubject && enrolledSubject !== "__none__" ? enrolledSubject : "");
  const [year, setYear] = useState(profile?.ano_escolar || "");
  // Plano gratuito: o ano escolar é só de leitura (vem do perfil).
  const yearLocked = isFreeUser && !!profile?.ano_escolar;

  // Sync subject/year when profile loads asynchronously
  useEffect(() => {
    if (enrolledSubject) setSubject(enrolledSubject);
  }, [enrolledSubject]);
  useEffect(() => {
    if (profile?.ano_escolar && (!year || isFreeUser)) setYear(profile.ano_escolar);
  }, [profile?.ano_escolar, isFreeUser]);
  const [mode, setMode] = useState("solve_resolve");
  const [loading, setLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState(0);
  const [result, setResult] = useState<SolveResult>({});
  const [hasResult, setHasResult] = useState(false);
  const resultRef = useRef<HTMLDivElement>(null);

  const handleImageSelect = (file: File) => {
    if (!file.type.startsWith("image/")) {
      toast.error("Por favor, seleciona um ficheiro de imagem.");
      return;
    }
    setImageFile(file);
    // Reduz fotos grandes (telemóvel) antes de mostrar e enviar à IA
    fileToCompressedDataUrl(file)
      .then(setImagePreview)
      .catch(() => toast.error("Não foi possível ler a imagem."));
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) handleImageSelect(file);
        return;
      }
    }
  };

  const removeImage = () => {
    setImageFile(null);
    setImagePreview(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSolve = async (exerciseText?: string) => {
    const text = exerciseText || exercise;
    if (!text.trim() && !imageFile) { toast.error("Escreve um exercício ou envia uma imagem."); return; }

    setLoading(true);
    setHasResult(false);
    setResult({});
    setLoadingStep(0);

    const interval = setInterval(() => {
      setLoadingStep(prev => (prev < loadingSteps.length - 1 ? prev + 1 : prev));
    }, 1500);

    try {
      if (isLimited) {
        const { allowed, warning, remaining: rem } = await recordQuestion();
        if (!allowed) {
          toast.error("Atingiste o limite de perguntas. Aguarda 20 horas para continuar.");
          setLoading(false);
          clearInterval(interval);
          return;
        }
        if (warning) {
          toast.warning(`Atenção: só te restam ${rem} ocasiões para perguntar ou resolver exercícios.`);
        }
      }

      const imgData = imagePreview || undefined;
      // Um id por exercício: os 4 passos contam como 1 pergunta no plano gratuito
      const sessionId = crypto.randomUUID();
      
      // Step 1: Analysis - send image here
      let analysis: any = null;
      try {
        analysis = await solveExercise({ exercise: text, mode: "solve_analyze", year, subject, imageBase64: imgData, sessionId });
      } catch (err: any) {
        toast.error("Erro na análise: " + (err.message || "Tenta novamente."));
        return;
      }
      
      // Validate subject match for free-plan students
      if (enrolledSubject && enrolledSubject !== "__none__" && analysis && !analysis.raw) {
        const detectedSubject = analysis.disciplina || analysis.subject || "";
        const normalizedDetected = normalizeSubjectName(detectedSubject);
        if (normalizedDetected && normalizedDetected !== enrolledSubject) {
          toast.error(`Só podes resolver exercícios de ${enrolledSubject}. O exercício introduzido parece ser de ${detectedSubject}.`);
          setLoading(false);
          clearInterval(interval);
          return;
        }
      }
      
      setResult(prev => ({ ...prev, analysis }));

      // Build a text summary from analysis to avoid re-sending the large image
      const analysisContext = analysis && !analysis.raw
        ? `[Exercício analisado] Disciplina: ${analysis.disciplina || "N/A"}, Tema: ${analysis.tema || "N/A"}, Subtema: ${analysis.subtema || "N/A"}, Dados: ${safeJoin(analysis.dados)}, Incógnitas: ${safeJoin(analysis.incognitas)}, Fórmulas: ${safeJoin(analysis.formulas)}. Enunciado original: ${text || "(imagem)"}`
        : text;

      // Step 2: Strategy - use text summary, no image
      let strategy: any = null;
      try {
        strategy = await solveExercise({ exercise: analysisContext, mode: "solve_strategy", year, subject, sessionId });
        setResult(prev => ({ ...prev, strategy }));
      } catch { /* non-critical */ }

      // Step 3: Solution - use text summary, no image
      let solution: any = null;
      try {
        solution = await solveExercise({ exercise: analysisContext, mode, year, subject, sessionId });
        setResult(prev => ({ ...prev, solution }));
      } catch (err: any) {
        toast.error("Erro na resolução: " + (err.message || "Tenta novamente."));
      }

      // Step 4: Practice - use text summary, no image
      let practice: any = null;
      if (["solve_resolve", "solve_explain", "solve_professor"].includes(mode)) {
        try {
          practice = await solveExercise({ exercise: analysisContext, mode: "solve_practice", year, subject, sessionId });
          setResult(prev => ({ ...prev, practice }));
        } catch { /* non-critical */ }
      }

      // Guardar no histórico (só se houve resolução)
      if (user && solution) {
        await saveAttempt({
          userId: user.id,
          selectedSubject: subject,
          year,
          mode,
          exerciseText: text || "(imagem)",
          hasImage: !!imgData,
          analysis,
          result: { analysis, strategy, solution, practice },
        });
        queryClient.invalidateQueries({ queryKey: ["exercise-attempts"] });
      }

      setHasResult(true);
      setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 300);
    } catch (err: any) {
      toast.error(err.message || "Erro ao resolver o exercício.");
    } finally {
      clearInterval(interval);
      setLoading(false);
    }
  };

  const handleTryExercise = (text: string) => {
    setExercise(text);
    window.scrollTo({ top: 0, behavior: "smooth" });
    setTimeout(() => handleSolve(text), 300);
  };

  const currentMode = modes.find(m => m.id === mode)!;

  return (
    <AppLayout>
      <div className="p-4 md:p-8 max-w-4xl mx-auto">
        {noSubjectAccess && (
          <Alert className="mb-4 border-amber-500/30 bg-amber-500/5">
            <AlertTriangle className="h-4 w-4 text-amber-500" />
            <AlertDescription className="text-sm">
              A tua conta não tem uma disciplina configurada corretamente. Vai a <strong>Definições</strong> e seleciona uma disciplina para poderes resolver exercícios.
            </AlertDescription>
          </Alert>
        )}
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="mb-6">
          <div className="flex items-center gap-3 mb-1">
            <div className="w-10 h-10 rounded-xl bg-gradient-hero flex items-center justify-center">
              <Brain className="w-5 h-5 text-primary-foreground" />
            </div>
            <div>
              <h1 className="text-xl md:text-2xl font-bold">Resolver Exercício</h1>
              <p className="text-xs text-muted-foreground">Aprende a pensar. Não apenas a responder.</p>
            </div>
          </div>
        </motion.div>

        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 }} className="flex flex-wrap gap-2 mb-4">
          {visibleSubjects.map(s => (
            <button key={s.id} onClick={() => !enrolledSubject && setSubject(subject === s.id ? "" : s.id)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium transition-all border ${subject === s.id ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:border-primary/30"} ${enrolledSubject ? "cursor-default" : ""}`}>
              <s.icon className="w-4 h-4" /> {s.id}
            </button>
          ))}
          <select value={year} onChange={(e) => !yearLocked && setYear(e.target.value)} disabled={yearLocked}
            title={yearLocked ? "No plano gratuito, o ano escolar é o do teu perfil" : undefined}
            className="px-3 py-2 rounded-lg text-sm border border-border bg-background text-foreground disabled:opacity-100 disabled:cursor-default disabled:bg-muted/40">
            <option value="">Ano escolar</option>
            {years.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        </motion.div>

        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }} className="flex gap-2 mb-4 overflow-x-auto pb-1">
          {modes.map(m => (
            <button key={m.id} onClick={() => setMode(m.id)}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-all border ${mode === m.id ? "border-primary bg-primary/10 text-primary" : "border-border text-muted-foreground hover:border-primary/30"}`}>
              <m.icon className="w-3.5 h-3.5" /> {m.label}
            </button>
          ))}
        </motion.div>

        <div className="flex items-center gap-2 mb-4 px-3 py-2 rounded-lg bg-secondary/50 text-xs text-muted-foreground">
          <currentMode.icon className="w-4 h-4 text-primary" />
          <span className="font-medium text-foreground">{currentMode.label}:</span> {currentMode.desc}
        </div>

        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 }} className="bg-card rounded-xl border border-border/50 shadow-card overflow-hidden mb-6">
          <textarea value={exercise} onChange={(e) => setExercise(e.target.value)} onPaste={handlePaste}
            placeholder="Escreve ou cola aqui o teu exercício... Ex: Resolve a equação 3x + 5 = 20"
            className="w-full p-4 bg-transparent resize-none min-h-[120px] text-sm focus:outline-none placeholder:text-muted-foreground/50" rows={4} />
          {imagePreview && (
            <div className="px-4 pb-2">
              <div className="relative inline-block">
                <img src={imagePreview} alt="Imagem do exercício" className="max-h-32 rounded-lg border border-border" />
                <button onClick={removeImage} aria-label="Remover imagem" className="absolute -top-2 -right-2 w-5 h-5 rounded-full bg-destructive text-destructive-foreground flex items-center justify-center text-xs font-bold"><span aria-hidden="true">✕</span></button>
              </div>
            </div>
          )}
          <input type="file" ref={fileInputRef} accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImageSelect(f); }} />
          <div className="flex items-center justify-between p-3 border-t border-border/30">
            <Button variant="outline" size="sm" className="text-xs gap-1.5" onClick={() => fileInputRef.current?.click()}><Upload className="w-3.5 h-3.5" /> Imagem</Button>
            <Button variant="hero" size="sm" onClick={() => handleSolve()} disabled={loading || (!exercise.trim() && !imageFile) || isOnCooldown || noSubjectAccess} className="gap-1.5">
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              {loading ? "A analisar…" : "Analisar Exercício"}
            </Button>
          </div>
        </motion.div>

        {isOnCooldown && (
          <Alert className="mb-4 border-amber-500/30 bg-amber-500/5">
            <Clock className="h-4 w-4 text-amber-500" />
            <AlertDescription className="text-sm">
              Atingiste o limite de 5 perguntas. Poderás voltar a usar em <strong>{getCooldownTimeLeft()}</strong>.
            </AlertDescription>
          </Alert>
        )}

        {showWarning && (
          <Alert className="mb-4 border-amber-500/30 bg-amber-500/5">
            <AlertTriangle className="h-4 w-4 text-amber-500" />
            <AlertDescription className="text-sm">
              Atenção: só te restam <strong>{remaining}</strong> ocasiões para perguntar ou resolver exercícios.
            </AlertDescription>
          </Alert>
        )}

        <AnimatePresence>
          {loading && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="mb-6 space-y-2">
              {loadingSteps.map((step, i) => (
                <motion.div key={step} initial={{ opacity: 0, x: -10 }} animate={{ opacity: i <= loadingStep ? 1 : 0.3, x: 0 }} transition={{ delay: i * 0.1 }}
                  className="flex items-center gap-3 p-3 rounded-lg bg-card border border-border/50">
                  {i < loadingStep ? (
                    <div className="w-5 h-5 rounded-full bg-primary flex items-center justify-center"><Sparkles className="w-3 h-3 text-primary-foreground" /></div>
                  ) : i === loadingStep ? (
                    <Loader2 className="w-5 h-5 text-primary animate-spin" />
                  ) : (
                    <div className="w-5 h-5 rounded-full border border-border" />
                  )}
                  <span className={`text-sm ${i <= loadingStep ? "font-medium" : "text-muted-foreground"}`}>{step}</span>
                </motion.div>
              ))}
            </motion.div>
          )}
        </AnimatePresence>

        <div ref={resultRef} className="space-y-4">
          {result.analysis && !result.analysis.raw && <AnalysisSummaryCard data={result.analysis} />}
          {result.strategy && !result.strategy.raw && <StrategyThinkingCard data={result.strategy} />}
          {result.solution && (() => {
            try {
              const sol = result.solution;
              const hasPassos = Array.isArray(sol.passos) && sol.passos.length > 0;
              return (
                <>
                  {mode === "solve_hint" && <HintInteractionCard data={sol} />}
                  {mode === "solve_professor" && <ProfessorModeBlock data={sol} />}
                  {mode === "solve_training" && sol.exercicio_treino && <TrainingFlowPanel data={sol} />}
                  {["solve_resolve", "solve_explain"].includes(mode) && hasPassos && (
                    <>
                      <StepByStepSolution steps={sol.passos} />
                      <ValidationSummaryCard data={sol} />
                    </>
                  )}
                  {(sol.raw || (!hasPassos && !["solve_hint", "solve_training"].includes(mode))) && (() => {
                    // Resposta que o servidor não conseguiu ler: tenta recuperar o JSON (mesmo cortado a meio)
                    const recuperada = recuperarJson(sol.raw);
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- formato livre vindo da IA
                    const recovered = recuperada?.dados as any;
                    if (recovered && Array.isArray(recovered.passos) && recovered.passos.length > 0) {
                      return (
                        <>
                          <StepByStepSolution steps={recovered.passos} />
                          {recuperada?.cortada ? (
                            <p className="text-sm text-muted-foreground px-1">
                              A explicação veio incompleta: mostramos os passos que chegaram. Carrega em «Analisar Exercício» para a obter completa.
                            </p>
                          ) : (
                            <ValidationSummaryCard data={recovered} />
                          )}
                        </>
                      );
                    }
                    // Show as readable text, stripping JSON formatting
                    const displayText = typeof sol.raw === "string" 
                      ? sol.raw.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim()
                      : "";
                    if (displayText) {
                      // Resposta em JSON que não foi possível ler (cortada): não mostrar código ao aluno.
                      const pareceJson = /^[[{]/.test(displayText);
                      return (
                        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="bg-card rounded-xl border border-border/50 shadow-card p-4">
                          {pareceJson ? (
                            <p className="text-sm text-muted-foreground">
                              A explicação passo a passo veio incompleta. Carrega em «Analisar Exercício» para tentar outra vez.
                            </p>
                          ) : (
                            <p className="text-sm whitespace-pre-wrap"><MathText text={displayText} /></p>
                          )}
                        </motion.div>
                      );
                    }
                    return null;
                  })()}
                </>
              );
            } catch {
              return (
                <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="bg-card rounded-xl border border-border/50 shadow-card p-4">
                  <p className="text-sm text-muted-foreground">Não foi possível apresentar a solução formatada. Tenta novamente.</p>
                </motion.div>
              );
            }
          })()}
          {result.practice && !result.practice.raw && <PracticeNextCard data={result.practice} onTryExercise={handleTryExercise} />}
          {hasResult && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex flex-wrap gap-2 mt-4 pb-4">
              <Button variant="outline" size="sm" className="gap-1.5 text-xs" onClick={() => { setResult({}); setHasResult(false); setExercise(""); }}>
                <RotateCcw className="w-3.5 h-3.5" /> Novo exercício
              </Button>
              <Button variant="outline" size="sm" className="gap-1.5 text-xs"><Bookmark className="w-3.5 h-3.5" /> Guardar</Button>
              <Button variant="outline" size="sm" className="gap-1.5 text-xs"><CalendarPlus className="w-3.5 h-3.5" /> Plano de estudo</Button>
            </motion.div>
          )}
        </div>

        {!hasResult && !loading && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.2 }}>
            <h3 className="text-sm font-medium text-muted-foreground mb-3">💡 Experimenta com estes exercícios:</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {exampleExercises
                .filter(ex => enrolledSubject ? ex.subject === enrolledSubject : (!subject || ex.subject === subject))
                .map((ex, i) => (
                <button key={i} onClick={() => { setExercise(ex.text); if (!enrolledSubject) setSubject(ex.subject); }}
                  className="text-left p-3 rounded-lg border border-border hover:border-primary/30 hover:bg-primary/5 transition-all text-sm">
                  <Badge variant="outline" className="text-[10px] mb-1">{ex.subject}</Badge>
                  <p className="line-clamp-2">{ex.text}</p>
                </button>
              ))}
            </div>
          </motion.div>
        )}
      </div>
    </AppLayout>
  );
}

function TrainingFlowPanel({ data }: { data: any }) {
  const [currentStep, setCurrentStep] = useState(0);
  const [userAnswers, setUserAnswers] = useState<Record<number, string>>({});
  const [revealed, setRevealed] = useState<Record<number, boolean>>({});
  const steps = data.etapas_esperadas || [];
  const step = steps[currentStep];

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="bg-card rounded-xl border border-border/50 shadow-card overflow-hidden">
      <div className="p-4 border-b border-border/50 bg-gradient-to-r from-green-500/5 to-primary/5">
        <div className="flex items-center gap-2">
          <Dumbbell className="w-5 h-5 text-green-600 dark:text-green-400" />
          <h3 className="font-semibold text-sm">Modo Treino — Tenta Resolver</h3>
        </div>
        <p className="text-xs text-muted-foreground mt-1">{data.exercicio_treino}</p>
      </div>
      <div className="p-4">
        <div className="flex gap-1 mb-4">
          {steps.map((_: any, i: number) => (
            <div key={i} className={`h-1.5 flex-1 rounded-full transition-all ${i <= currentStep ? "bg-primary" : "bg-border"}`} />
          ))}
        </div>
        {step && (
          <div className="space-y-3">
            <div className="text-sm font-medium">Etapa {step.numero}: {step.descricao}</div>
            <textarea value={userAnswers[currentStep] || ""} onChange={(e) => setUserAnswers(prev => ({ ...prev, [currentStep]: e.target.value }))}
              placeholder="Escreve a tua resposta..." className="w-full p-3 bg-secondary/50 rounded-lg border border-border text-sm resize-none min-h-[60px] focus:outline-none focus:ring-1 focus:ring-primary" />
            <div className="flex gap-2">
              <Button size="sm" onClick={() => setRevealed(prev => ({ ...prev, [currentStep]: true }))}>Verificar</Button>
              {revealed[currentStep] && currentStep < steps.length - 1 && (
                <Button size="sm" variant="outline" onClick={() => setCurrentStep(prev => prev + 1)}>Próxima etapa →</Button>
              )}
            </div>
            {revealed[currentStep] && (
              <div className="space-y-2">
                <div className="p-3 rounded-lg bg-green-500/5 border border-green-500/20">
                  <div className="text-xs font-medium text-green-600 dark:text-green-400 mb-1">✅ RESPOSTA ESPERADA</div>
                  <p className="text-sm">{step.resposta_correta}</p>
                </div>
                {step.dica_se_errar && (
                  <div className="p-3 rounded-lg bg-amber-500/5 border border-amber-500/20">
                    <div className="text-xs font-medium text-amber-600 dark:text-amber-400 mb-1">💡 DICA</div>
                    <p className="text-sm">{step.dica_se_errar}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </motion.div>
  );
}
