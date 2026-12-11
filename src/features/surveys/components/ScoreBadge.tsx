import { Badge } from "@/components/ui/badge";
import {
  SURVEY_QUESTIONS,
  averageScore,
  scoredAnswers,
  type SurveyAnswers,
  type SurveySequenceConfig,
} from "../sequence";

interface ScoreBadgeProps {
  score: number | null | undefined;
  answers?: SurveyAnswers | null;
  sequenceConfig?: SurveySequenceConfig;
}

export function ScoreBadge({ score, answers, sequenceConfig }: ScoreBadgeProps) {
  const questions = sequenceConfig?.questions ?? SURVEY_QUESTIONS;
  const hasAnyAnswer =
    answers != null && questions.some((q) => answers[q.key] !== undefined);

  if (score == null && hasAnyAnswer) {
    const scored = scoredAnswers(answers, sequenceConfig);
    const avg = averageScore(scored.map((a) => a.score));

    return (
      <div className="space-y-1.5 min-w-[220px]">
        <div className="flex items-center gap-1.5">
          <Badge variant="outline" className="font-bold whitespace-nowrap">
            Média: {avg != null ? avg.toLocaleString("pt-BR") : "N/A"} / 10
          </Badge>
        </div>
        <div className="grid grid-cols-1 gap-0.5 text-[11px] leading-snug">
          {questions.map((q, idx) => {
            const val = answers?.[q.key];
            if (val === undefined) return null;
            return (
              <div
                key={q.key}
                className="flex items-center justify-between gap-2 text-muted-foreground"
              >
                <span className="truncate max-w-[165px]" title={q.label}>
                  {idx + 1}. {q.label}:
                </span>
                <span
                  className={`font-mono font-semibold shrink-0 ${
                    val === null
                      ? "text-muted-foreground"
                      : val >= 7
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
                  }`}
                >
                  {val === null ? "N/A" : val}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  if (score == null) return <span className="text-muted-foreground font-medium">—</span>;

  if (score >= 9) {
    return (
      <Badge className="bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20 font-bold">
        {score} (Promotor)
      </Badge>
    );
  }
  if (score >= 7) {
    return (
      <Badge className="bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30 hover:bg-amber-500/20 font-bold">
        {score} (Neutro)
      </Badge>
    );
  }
  return (
    <Badge className="bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30 hover:bg-rose-500/20 font-bold">
      {score} (Detrator)
    </Badge>
  );
}
