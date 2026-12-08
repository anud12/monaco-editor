export interface OpenedFile {
  name: string;
  content: string;
}

export async function readFiles(files: FileList): Promise<OpenedFile[]> {
  return Promise.all(Array.from(files, async (file: File): Promise<OpenedFile> => ({
    name: file.name,
    content: await file.text(),
  })));
}

export function downloadFile(name: string, content: string, mimeType: string = 'text/plain;charset=utf-8'): void {
  const url: string = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link: HTMLAnchorElement = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout((): void => URL.revokeObjectURL(url), 1000);
}
