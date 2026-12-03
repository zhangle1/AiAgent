export type FeedbackStatus = "pending" | "resolved" | "closed";
export type FeedbackCategory = "bug" | "feature" | "other";

export type FeedbackSummary = {
  id: string;
  title: string;
  category: FeedbackCategory;
  status: FeedbackStatus;
  created_at: string;
  is_mine: boolean;
  can_view_details: boolean;
};

export type FeedbackAttachment = { id: string; name: string; content_type: string; size_bytes: number };

export type FeedbackDetail = {
  summary: FeedbackSummary;
  description: string;
  submitted_by: string;
  attachments: FeedbackAttachment[];
  resolution: string;
  updated_at: string;
  version: number;
  can_manage: boolean;
};

export type FeedbackPage = { items: FeedbackSummary[]; has_more: boolean };
