import { appendFileSync } from "node:fs";
import {
  type FileNews,
  lineOfFileNews,
  msOnClockOfEveryProcess,
  OUTPUT_NAME_OF_FILE_NEWS,
} from "./file-news.ts";

type FileOfTests = Readonly<{
  moduleId: string;
  project: Readonly<{ globalConfig: Readonly<{ outputFile?: unknown }> }>;
}>;

function tellFileNews(event: FileNews["event"], { moduleId, project }: FileOfTests): void {
  const newsFile = String(Reflect.get(Object(project.globalConfig.outputFile), OUTPUT_NAME_OF_FILE_NEWS));
  appendFileSync(newsFile, lineOfFileNews({ event, file: moduleId, atMs: msOnClockOfEveryProcess() }));
}

export default class FileNewsReporter {
  onTestModuleQueued(file: FileOfTests): void {
    tellFileNews("started", file);
  }

  onTestModuleEnd(file: FileOfTests): void {
    tellFileNews("ended", file);
  }
}
