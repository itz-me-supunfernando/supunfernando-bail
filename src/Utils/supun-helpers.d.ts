/* supunfernando-baileys — Maintained by Mr. Supun Fernando (https://supunofc.site). */
export declare function getViewOnceText(msg: any): string | null;
export declare function parseButtonReply(msg: any): { id: string; text: string; kind: string } | null;
export declare function makeJsonFileScheduleStore(filePath: string): {
	load: () => Promise<any[]>;
	save: (items: any[]) => Promise<void>;
};
export declare function useSupunAuthState(folder: string, options?: {
	onRecover?: (info: { action: 'restored-from-backup' | 'quarantined'; file: string }) => void;
}): Promise<any>;
export declare function exportSessionBackup(folder: string, password?: string): Promise<Buffer>;
export declare function importSessionBackup(backup: Buffer | Uint8Array, folder: string, password?: string): Promise<number>;
export declare function canRenderHtmlPreview(): Promise<boolean>;
export declare function renderHtmlPreview(html: string, options?: {
	quality?: 'high' | 'medium' | 'low';
	scale?: number;
	outputWidth?: number;
}): Promise<Buffer>;
export declare function attachSupunHelpers<T>(sock: T): T;
