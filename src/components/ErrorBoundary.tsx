import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isQuotaExceededMessage } from '../firebase';
import firebaseConfig from '../../firebase-applet-config.json';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isPermissionError: boolean;
  isQuotaError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      isPermissionError: false,
      isQuotaError: false,
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const raw = error?.message ?? 'Erreur inattendue';
    let parsedError = raw;
    let isPermissionError = false;

    try {
      const json = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
      if (json && typeof json.error === 'string') {
        parsedError =
          json.operationType && json.path
            ? `${json.operationType} ${json.path} — ${json.error}`
            : json.error;
        isPermissionError = /permission|insufficient/i.test(json.error);
      }
    } catch {
      isPermissionError = /permission|insufficient/i.test(raw);
    }

    return {
      hasError: true,
      errorMessage: parsedError,
      isPermissionError,
      isQuotaError: isQuotaExceededMessage(parsedError),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Application ErrorBoundary:', error, info);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const quotaUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/data?openUpgradeDialog=true`;

    return (
      <div className="min-h-screen w-screen bg-[#0c1424] text-white flex items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-3xl bg-[#152238] border-4 border-[#ffd166] shadow-[0_14px_0_#070d18] p-7 space-y-4">
          <h1 className="text-2xl font-extrabold text-[#ffd166]">
            Oups ! Une erreur est survenue
          </h1>
          <p className="text-sm text-slate-200 leading-relaxed">
            {this.state.isQuotaError
              ? 'Le quota gratuit quotidien de la base de données est atteint (réinitialisation à minuit heure Pacifique).'
              : this.state.isPermissionError
                ? "Les permissions Firestore ont refusé l'opération demandée."
                : "L'application a rencontré un problème inattendu."}
          </p>
          <div className="rounded-xl bg-[#0b1322] border border-slate-700 p-3 text-xs font-mono text-amber-200 break-words">
            {this.state.errorMessage}
          </div>
          {this.state.isQuotaError && (
            <a
              href={quotaUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-block text-xs font-semibold text-sky-300 underline"
            >
              Consulter le quota Firestore dans la console Firebase
            </a>
          )}
          <div className="pt-2 flex gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-5 py-3 rounded-2xl bg-[#ffd166] hover:bg-[#ffe08a] text-slate-950 font-extrabold text-sm shadow-[0_4px_0_#c48f18] active:translate-y-0.5 cursor-pointer transition-all"
            >
              Recharger le jeu
            </button>
          </div>
        </div>
      </div>
    );
  }
}
