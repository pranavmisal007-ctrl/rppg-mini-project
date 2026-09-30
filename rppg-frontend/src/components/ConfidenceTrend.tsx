import { LineChart, Line, ResponsiveContainer, YAxis, ReferenceLine } from "recharts";

interface ConfidenceTrendProps {
  history: number[];
  currentScore: number;
}

export function ConfidenceTrend({ history, currentScore }: ConfidenceTrendProps) {
  const data = history.map((val, i) => ({ index: i, value: val }));
  
  let strokeColor = "#ef4444"; // red
  if (currentScore >= 70) strokeColor = "#10b981"; // emerald
  else if (currentScore >= 45) strokeColor = "#fbbf24"; // yellow

  return (
    <div className="h-20 w-full mt-2 relative">
      <div className="absolute -top-5 left-0 text-xs text-slate-500">
        Confidence Trend (Rolling)
      </div>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 5, right: 0, left: 0, bottom: 5 }}>
          <YAxis domain={[0, 100]} hide />
          <ReferenceLine y={45} stroke="#fbbf24" strokeDasharray="3 3" />
          <Line
            type="monotone"
            dataKey="value"
            stroke={strokeColor}
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
      <div className="absolute bottom-0 right-0 text-[10px] text-yellow-500">45%</div>
    </div>
  );
}
