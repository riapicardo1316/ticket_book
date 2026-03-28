import { useState, useEffect, useCallback } from 'react';

export interface Group {
  jid: string;
  name: string;
  participantCount: number;
}

export interface OnboardingState {
  step: 1 | 2 | 3 | '3b' | 'complete';
  messenger: 'whatsapp' | 'telegram' | null;
  googleConnected: boolean;
  messengerConnected: boolean;
  groups: Group[];
  error: string | null;
  loading: boolean;
}

export function useOnboarding() {
  const [state, setState] = useState<OnboardingState>({
    step: 1,
    messenger: null,
    googleConnected: false,
    messengerConnected: false,
    groups: [],
    error: null,
    loading: true,
  });

  useEffect(() => {
    const sessionToken = sessionStorage.getItem('sessionToken') || '';
    fetch('/api/auth/status', {
      headers: { 'X-Session-Token': sessionToken },
    })
      .then((res) => res.json())
      .then((data) => {
        let step: OnboardingState['step'] = 1;
        if (data.google && data.messengerConnected) step = 'complete';
        else if (data.google && data.messenger) step = 3;
        else if (data.google) step = 2;

        setState((s) => ({
          ...s,
          step,
          googleConnected: !!data.google,
          messenger: data.messenger || null,
          messengerConnected: !!data.messengerConnected,
          loading: false,
        }));
      })
      .catch(() => {
        setState((s) => ({ ...s, loading: false }));
      });
  }, []);

  const setGoogleConnected = useCallback((sessionToken: string) => {
    sessionStorage.setItem('sessionToken', sessionToken);
    setState((s) => ({ ...s, googleConnected: true, step: 2, error: null }));
  }, []);

  const setMessenger = useCallback((messenger: 'whatsapp' | 'telegram') => {
    setState((s) => ({ ...s, messenger, step: 3, error: null }));
  }, []);

  const setMessengerConnected = useCallback(() => {
    setState((s) => {
      const nextStep = s.messenger === 'whatsapp' ? '3b' as const : 'complete' as const;
      return { ...s, messengerConnected: true, step: nextStep, error: null };
    });
  }, []);

  const setGroups = useCallback((groups: Group[]) => {
    setState((s) => ({ ...s, groups }));
  }, []);

  const setComplete = useCallback(() => {
    setState((s) => ({ ...s, step: 'complete' }));
  }, []);

  const setError = useCallback((error: string | null) => {
    setState((s) => ({ ...s, error }));
  }, []);

  const resetAll = useCallback(() => {
    sessionStorage.removeItem('sessionToken');
    setState({
      step: 1,
      messenger: null,
      googleConnected: false,
      messengerConnected: false,
      groups: [],
      error: null,
      loading: false,
    });
  }, []);

  return {
    ...state,
    setGoogleConnected,
    setMessenger,
    setMessengerConnected,
    setGroups,
    setComplete,
    setError,
    resetAll,
  };
}
