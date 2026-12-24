export type ReadingProgress = { page: number; revision: number; updated_at: string };
export type ReadingBook = {
  id: string;
  title: string;
  category: string;
  description: string;
  importer: string;
  pages: number;
  created_at: string;
  progress: ReadingProgress | null;
};
export type ReadingMode = "chat" | "read" | "code";
export type ReadingAction = "chat" | "explain" | "example" | "implement";
export type Crop = { x: number; y: number; width: number; height: number };
