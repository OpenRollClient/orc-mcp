interface IChromeEvent<T extends readonly unknown[], R = void> {
  addListener(listener: (...args: T) => R): void;
}

interface IChromeTab {
  id?: number;
  url?: string;
}

interface IChromeMessageSender {
  id?: string;
  url?: string;
  frameId?: number;
  documentId?: string;
  tab?: IChromeTab;
}

interface IChromePort {
  name: string;
  sender?: IChromeMessageSender;
  onMessage: IChromeEvent<[unknown]>;
  onDisconnect: IChromeEvent<[]>;
  postMessage(data: unknown): void;
  disconnect(): void;
}

type ChromeSendResponse = (reply: unknown) => void;

interface IChromeRuntime {
  id: string;
  getURL(path: string): string;
  connect(options: { name: string }): IChromePort;
  sendMessage(message: unknown): Promise<unknown>;
  onConnect: IChromeEvent<[IChromePort]>;
  onMessage: IChromeEvent<[unknown, IChromeMessageSender, ChromeSendResponse], void | true>;
}

interface IChromeInjectionResult {
  documentId: string;
  frameId: number;
}

interface IChromeInjectionTarget {
  tabId: number;
}

interface IChromeInjection {
  target: IChromeInjectionTarget;
  files: string[];
}

interface IChromeMessageTarget {
  documentId: string;
}

interface IChromeTabsQuery {
  active: boolean;
  currentWindow: boolean;
}

declare const chrome: {
  runtime: IChromeRuntime;
  scripting: {
    executeScript(options: IChromeInjection): Promise<IChromeInjectionResult[]>;
  };
  tabs: {
    get(tabId: number): Promise<IChromeTab>;
    query(options: IChromeTabsQuery): Promise<IChromeTab[]>;
    sendMessage(tabId: number, message: unknown, options: IChromeMessageTarget): Promise<unknown>;
  };
};
