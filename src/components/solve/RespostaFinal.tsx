import { MathText } from "@/components/MathText";
import type { ItemResposta } from "@/lib/texto-ia";

// Resposta final: uma linha por resposta (a IA pode devolver várias, ex.: átomos de O e de N),
// cada uma com o seu rótulo e a sua unidade.
export default function RespostaFinal({ itens, className = "" }: { itens: ItemResposta[]; className?: string }) {
  if (itens.length === 1 && !itens[0].rotulo) {
    const [i] = itens;
    return (
      <div className={`text-lg font-bold ${className}`}>
        <MathText text={i.valor} />
        {i.unidade && <span className="text-sm font-normal ml-1">(<MathText text={i.unidade} />)</span>}
      </div>
    );
  }
  return (
    <ul className={`space-y-1 ${className}`}>
      {itens.map((i, k) => (
        <li key={k} className="text-lg font-bold">
          {i.rotulo && <span className="text-sm font-medium text-muted-foreground mr-1.5"><MathText text={i.rotulo} />:</span>}
          <MathText text={i.valor} />
          {i.unidade && <span className="text-sm font-normal ml-1"><MathText text={i.unidade} /></span>}
        </li>
      ))}
    </ul>
  );
}
