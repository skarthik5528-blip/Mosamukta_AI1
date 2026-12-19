import fs from 'node:fs';
import path from 'node:path';

export type FraudCategory =
  | 'UPI Scams'
  | 'Loan Scams'
  | 'Job Scams'
  | 'Investment Scams'
  | 'Phishing'
  | 'Banking Fraud'
  | 'Social Media Scams'
  | 'Digital Arrest Scams'
  | 'Other Cyber Frauds';

export type ContactMethod =
  | 'WhatsApp'
  | 'Phone Call'
  | 'SMS'
  | 'Instagram'
  | 'Facebook'
  | 'Telegram'
  | 'Website'
  | 'Email'
  | 'Other';

export type ModerationStatus = 'Pending Review' | 'Published' | 'Under Review' | 'Removed';

export interface FeedPostRecord {
  id: string;
  user_id: string;
  author_name: string;
  title: string;
  description: string;
  category: FraudCategory;
  contact_method: ContactMethod;
  incident_date: string;
  city: string;
  state: string;
  loss_amount?: number;
  advice?: string;
  anonymous: boolean;
  is_demo: boolean;
  media_urls: string[];
  ai_summary?: string;
  moderation_status: ModerationStatus;
  created_at: string;
  updated_at: string;
}

export interface FeedCommentRecord {
  id: string;
  post_id: string;
  user_id: string;
  author_name: string;
  content: string;
  parent_comment_id?: string;
  created_at: string;
}

export interface FeedLikeRecord {
  id: string;
  post_id: string;
  user_id: string;
  created_at: string;
}

export interface FeedSavedRecord {
  id: string;
  post_id: string;
  user_id: string;
  created_at: string;
}

export interface FeedReportRecord {
  id: string;
  post_id: string;
  reporter_id: string;
  reason: string;
  description: string;
  status: 'Pending Review' | 'Reviewed';
  created_at: string;
}

export interface FeedDatabase {
  posts: FeedPostRecord[];
  comments: FeedCommentRecord[];
  likes: FeedLikeRecord[];
  saved_posts: FeedSavedRecord[];
  reports: FeedReportRecord[];
}

export const FRAUD_CATEGORIES: FraudCategory[] = [
  'UPI Scams',
  'Loan Scams',
  'Job Scams',
  'Investment Scams',
  'Phishing',
  'Banking Fraud',
  'Social Media Scams',
  'Digital Arrest Scams',
  'Other Cyber Frauds',
];

export const CONTACT_METHODS: ContactMethod[] = [
  'WhatsApp',
  'Phone Call',
  'SMS',
  'Instagram',
  'Facebook',
  'Telegram',
  'Website',
  'Email',
  'Other',
];

function createSeedDatabase(): FeedDatabase {
  const now = Date.now();
  return {
    posts: [
      {
        id: 'demo-loan-scam-1',
        user_id: 'system-demo',
        author_name: 'Community Awareness Demo',
        title: 'Fake Loan Approval Message',
        description:
          'I received a WhatsApp message saying that my personal loan was approved. They asked me to pay ₹1,500 as a processing fee before releasing the amount. After I paid, they demanded more money.',
        category: 'Loan Scams',
        contact_method: 'WhatsApp',
        incident_date: '2026-12-10',
        city: 'Bengaluru',
        state: 'Karnataka',
        loss_amount: 1500,
        advice: 'Never pay upfront processing or verification fees to receive a loan.',
        anonymous: false,
        is_demo: true,
        media_urls: [],
        ai_summary:
          'Warning signs: The sender requested an advance processing fee and promised loan disbursement after payment. Never pay an unknown person to release a loan without independently verifying the lender.',
        moderation_status: 'Published',
        created_at: new Date(now - 3600 * 1000 * 5).toISOString(),
        updated_at: new Date(now - 3600 * 1000 * 5).toISOString(),
      },
      {
        id: 'demo-upi-scam-2',
        user_id: 'system-demo',
        author_name: 'Community Awareness Demo',
        title: 'Received a Fake UPI Payment Request',
        description:
          'Someone contacted me pretending to be a buyer. They sent a payment request and told me to enter my UPI PIN to receive the money.',
        category: 'UPI Scams',
        contact_method: 'Phone Call',
        incident_date: '2026-12-12',
        city: 'Hyderabad',
        state: 'Telangana',
        advice: 'You NEVER need to enter your UPI PIN to receive money—UPI PIN is only for sending money.',
        anonymous: false,
        is_demo: true,
        media_urls: [],
        ai_summary:
          'Warning signs: Asking a recipient to enter their UPI PIN to receive funds is a classic UPI collect-request scam.',
        moderation_status: 'Published',
        created_at: new Date(now - 3600 * 1000 * 3).toISOString(),
        updated_at: new Date(now - 3600 * 1000 * 3).toISOString(),
      },
      {
        id: 'demo-job-scam-3',
        user_id: 'system-demo',
        author_name: 'Community Awareness Demo',
        title: 'Work From Home Job Fraud',
        description:
          'I received a work-from-home job offer through Telegram. Initially, they gave small tasks and showed fake profits. Later, they asked me to deposit a large amount.',
        category: 'Job Scams',
        contact_method: 'Telegram',
        incident_date: '2026-12-15',
        city: 'Chennai',
        state: 'Tamil Nadu',
        advice: 'Avoid task-based Telegram/WhatsApp jobs that ask you to deposit money to unlock earnings.',
        anonymous: false,
        is_demo: true,
        media_urls: [],
        ai_summary:
          'Warning signs: Task-based fake profit lures followed by upfront deposit demands are hallmarks of prepaid task scams.',
        moderation_status: 'Published',
        created_at: new Date(now - 3600 * 1000 * 1).toISOString(),
        updated_at: new Date(now - 3600 * 1000 * 1).toISOString(),
      },
    ],
    comments: [],
    likes: [],
    saved_posts: [],
    reports: [],
  };
}

export class FeedStore {
  private dbPath: string | null;
  private db: FeedDatabase;

  constructor(
    dbPath: string | null = process.env.FEED_DB_PATH?.trim() ||
      path.resolve(process.cwd(), 'data', 'feed-db.json')
  ) {
    this.dbPath = dbPath;
    this.db = this.load();
  }

  private load(): FeedDatabase {
    if (!this.dbPath) return createSeedDatabase();
    try {
      if (fs.existsSync(this.dbPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.dbPath, 'utf-8')) as Partial<FeedDatabase>;
        return {
          posts: Array.isArray(parsed.posts) ? parsed.posts : createSeedDatabase().posts,
          comments: Array.isArray(parsed.comments) ? parsed.comments : [],
          likes: Array.isArray(parsed.likes) ? parsed.likes : [],
          saved_posts: Array.isArray(parsed.saved_posts) ? parsed.saved_posts : [],
          reports: Array.isArray(parsed.reports) ? parsed.reports : [],
        };
      }
    } catch {
      // Fallback to seed if corrupted
    }
    const seed = createSeedDatabase();
    this.persist(seed);
    return seed;
  }

  private persist(target: FeedDatabase = this.db): void {
    if (!this.dbPath) return;
    try {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
      fs.writeFileSync(this.dbPath, JSON.stringify(target, null, 2), 'utf-8');
    } catch {
      // Ignore write errors in read-only test environments
    }
  }

  public getRawDb(): FeedDatabase {
    return this.db;
  }

  public save(): void {
    this.persist(this.db);
  }
}
