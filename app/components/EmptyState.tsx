import { Empty } from "../ui/ui.tsx";

export interface EmptyStateProps {
  title: string;
  body: string;
}

export function EmptyState({ title, body }: EmptyStateProps) {
  return <Empty title={title} body={body} />;
}
