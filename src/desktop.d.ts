import type {
  AccountFolderChoice,
  AccountInput,
  Contact,
  AccountPublic,
  AccountTestResult,
  EmailRule,
  AppSettings,
  Attachment,
  Calendar,
  CalendarChangeResult,
  CalendarEvent,
  CalendarSyncResult,
  ComposeCompletedEvent,
  ComposePayload,
  ComposeState,
  ComposeWindowState,
  CreateCalendarResult,
  DesktopShortcutStatus,
  DraftResult,
  EmptyFolderResult,
  EventDeleteChange,
  FolderId,
  FolderMutationResult,
  FolderRoleOverrides,
  InstantMailStatus,
  MailActionResult,
  MailSyncResult,
  MailtoLink,
  OAuthAppsInfo,
  OAuthProvider,
  SpellCheckLanguages,
  OutOfOfficeSettings,
  OAuthSaveAppInput,
  OutboxEvent,
  OutgoingMessage,
  RestoredMessage,
  ReturnedMessage,
  SetDefaultMailResult,
  SignatureFormat,
  SyncFolderChoice,
} from './types';

declare global {
  interface Window {
    daymail?: {
      isDesktop: boolean;
      platform: string;
      /** True in the Microsoft Store package. */
      isStoreApp: boolean;
      window: {
        minimize: () => void;
        toggleMaximize: () => void;
        close: () => void;
        isMaximized: () => Promise<boolean>;
        onMaximizedChange: (callback: (maximized: boolean) => void) => () => void;
      };
      getVersion: () => Promise<string>;
      openExternal: (url: string) => void;
      mailto: {
        onOpen: (callback: (link: MailtoLink) => void) => () => void;
        isDefault: () => Promise<boolean>;
        setDefault: () => Promise<SetDefaultMailResult>;
      };
      sync: {
        onUpdated: (callback: (event: { accountId: string }) => void) => () => void;
        instantStatus: () => Promise<InstantMailStatus>;
      };
      account: {
        get: () => Promise<AccountPublic | null>;
        list: () => Promise<AccountPublic[]>;
        switch: (input: { id: string }) => Promise<AccountPublic>;
        folderChoices: (accountId: string) => Promise<AccountFolderChoice[]>;
        saveFolderRoles: (input: {
          accountId: string;
          folderRoles: FolderRoleOverrides;
        }) => Promise<AccountPublic>;
        syncFolderChoices: (accountId: string) => Promise<SyncFolderChoice[]>;
        saveSyncFolders: (input: {
          accountId: string;
          syncFolders: string[] | null;
        }) => Promise<AccountPublic>;
        saveSignature: (input: {
          accountId: string;
          signature: string;
          signatureHtml?: string;
          signatureFormat?: SignatureFormat;
        }) => Promise<AccountPublic>;
        saveFavoriteFolders: (input: {
          accountId: string;
          favoriteFolders: string[];
        }) => Promise<AccountPublic>;
        saveRules: (input: {
          accountId: string;
          rules: EmailRule[];
        }) => Promise<AccountPublic>;
        saveOutOfOffice: (input: {
          accountId: string;
          outOfOffice: OutOfOfficeSettings;
        }) => Promise<AccountPublic>;
        test: (config: AccountInput) => Promise<AccountTestResult>;
        save: (config: AccountInput) => Promise<AccountPublic>;
        disconnect: (accountId?: string) => Promise<{ disconnected: boolean; revoked: boolean }>;
      };
      oauth: {
        apps: () => Promise<OAuthAppsInfo>;
        saveApp: (input: OAuthSaveAppInput) => Promise<OAuthAppsInfo>;
        connect: (input: { provider: OAuthProvider; accountId?: string }) => Promise<AccountPublic>;
        cancel: () => Promise<{ canceled: boolean }>;
      };
      mail: {
        cached: (accountId?: string) => Promise<MailSyncResult>;
        getBody: (payload: { emailId: string; accountId?: string }) => Promise<{ body: string }>;
        sync: (accountId?: string) => Promise<MailSyncResult>;
        search: (payload: { query: string; accountId?: string }) => Promise<MailSyncResult>;
        setFlags: (payload: { ids: string[]; read?: boolean; starred?: boolean; accountId?: string }) => Promise<{ ok: boolean }>;
        createFolder: (payload: {
          accountId?: string;
          name: string;
          parentId?: FolderId | null;
        }) => Promise<FolderMutationResult>;
        renameFolder: (payload: {
          accountId?: string;
          id: FolderId;
          name: string;
        }) => Promise<FolderMutationResult>;
        moveFolder: (payload: {
          accountId?: string;
          id: FolderId;
          parentId?: FolderId | null;
        }) => Promise<FolderMutationResult>;
        deleteFolder: (payload: {
          accountId?: string;
          id: FolderId;
        }) => Promise<FolderMutationResult>;
        move: (payload: { ids: string[]; target: string; accountId?: string }) => Promise<MailActionResult>;
        moveBetweenAccounts: (payload: {
          sourceAccountId: string;
          targetAccountId: string;
          ids: string[];
          target: string;
        }) => Promise<MailActionResult>;
        remove: (payload: { ids: string[]; permanent: boolean; accountId?: string }) => Promise<MailActionResult>;
        emptyTrash: (payload: { accountId: string }) => Promise<EmptyFolderResult>;
        emptySpam: (payload: { accountId: string }) => Promise<EmptyFolderResult>;
        getSource: {
          (payload: { emailId: string; accountId: string }): Promise<{ source: string }>;
          (payload: { emailId: string; accountId: string; format: 'bytes' }): Promise<{
            bytes: Uint8Array<ArrayBuffer>;
          }>;
        };
        downloadAttachment: (payload: {
          emailId: string;
          attachmentId: string;
          accountId?: string;
        }) => Promise<{ attachment: Attachment }>;
        saveDraft: (payload: ComposePayload) => Promise<DraftResult>;
      };
      outbox: {
        send: (message: OutgoingMessage) => Promise<{ id: string }>;
        undo: (id: string) => Promise<ReturnedMessage | null>;
        release: (id: string) => Promise<void>;
        restore: () => Promise<RestoredMessage[]>;
        onChanged: (callback: (event: OutboxEvent) => void) => () => void;
      };
      settings: {
        get: () => Promise<AppSettings>;
        save: (input: Partial<AppSettings>) => Promise<AppSettings>;
        spellCheckLanguages: () => Promise<SpellCheckLanguages>;
        desktopShortcutStatus: () => Promise<DesktopShortcutStatus>;
        createDesktopShortcut: () => Promise<DesktopShortcutStatus>;
        openStartupApps: () => Promise<boolean>;
      };
      compose: {
        getState: () => Promise<ComposeWindowState>;
        openReply: (input: { compose: ComposeState; accountId: string }) => Promise<boolean>;
        closeWindow: () => Promise<boolean>;
        notifyUpdated: (input: {
          accountId: string;
          message?: string;
          tone?: ComposeCompletedEvent['tone'];
        }) => Promise<boolean>;
        onCloseRequest: (callback: () => void) => () => void;
        onCompleted: (callback: (event: ComposeCompletedEvent) => void) => () => void;
      };
      calendar: {
        cached: (accountId?: string) => Promise<CalendarSyncResult>;
        sync: (accountId?: string) => Promise<CalendarSyncResult>;
        saveEvent: (event: CalendarEvent & { accountId?: string }) => Promise<CalendarChangeResult>;
        deleteEvent: (payload: {
          id: string;
          scope?: 'single' | 'series';
          accountId: string;
        }) => Promise<{ id: string }>;
        undoDelete: (id: string) => Promise<boolean>;
        onDeleteChanged: (callback: (change: EventDeleteChange) => void) => () => void;
        createCalendar: (payload: {
          name: string;
          color: string;
          accountId?: string;
        }) => Promise<CreateCalendarResult>;
      };
      contacts: {
        cached: (accountId?: string) => Promise<Contact[]>;
        sync: (accountId?: string) => Promise<Contact[]>;
      };
    };
  }
}

export {};
