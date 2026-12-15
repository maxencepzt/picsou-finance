import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { extractErrorMessage } from '@/lib/errors'
import { useUpdateSyncSchedule } from '@/features/admin/hooks'
import type { AdminSyncScheduleSettings } from '@/features/admin/api'
import { SettingsCard, StatusText } from '../components/SettingsBlocks'

const MAX_TIMES = 4
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const SUGGESTED_TIMES = ['08:00', '12:00', '18:00', '22:00']

const canonical = (times: string[]) => [...times].sort().join(',')

export function SyncScheduleSection({ settings }: { settings: AdminSyncScheduleSettings }) {
  const { t } = useTranslation()
  const update = useUpdateSyncSchedule()
  const [times, setTimes] = useState(settings.times)

  const invalid = times.some(time => !TIME_RE.test(time)) || new Set(times).size !== times.length
  const dirty = canonical(times) !== canonical(settings.times)

  function addTime() {
    setTimes(prev => [...prev, SUGGESTED_TIMES.find(time => !prev.includes(time)) ?? '12:00'])
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    update.mutate(times)
  }

  return (
    <form onSubmit={onSubmit} noValidate>
      <SettingsCard
        title={t('admin.syncSchedule.title')}
        description={t('admin.syncSchedule.description', { timezone: settings.timezone })}
        footer={
          <>
            {update.error && (
              <p role="alert" className="text-[13px] text-destructive sm:mr-auto">
                {extractErrorMessage(update.error)}
              </p>
            )}
            {update.isSuccess && !dirty && <StatusText tone="ok">{t('admin.syncSchedule.saved')}</StatusText>}
            <Button type="submit" size="xs" disabled={update.isPending || !dirty || invalid}>
              {update.isPending && <Loader2 className="animate-spin" aria-hidden="true" />}
              {t('common.save')}
            </Button>
          </>
        }
      >
        <div className="space-y-3 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {times.map((time, index) => (
              <div key={index} className="flex items-center gap-1">
                <Input
                  type="time"
                  step={60}
                  value={time}
                  onChange={e =>
                    setTimes(prev => prev.map((item, i) => (i === index ? e.target.value : item)))
                  }
                  aria-label={t('admin.syncSchedule.timeLabel', { index: index + 1 })}
                  aria-invalid={invalid}
                  className="h-9 w-32 tabular-nums"
                />
                {times.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setTimes(prev => prev.filter((_, i) => i !== index))}
                    aria-label={t('admin.syncSchedule.removeTime')}
                    className="text-muted-foreground"
                  >
                    <X aria-hidden="true" />
                  </Button>
                )}
              </div>
            ))}
            {times.length < MAX_TIMES && (
              <Button type="button" variant="outline" size="xs" onClick={addTime}>
                <Plus aria-hidden="true" />
                {t('admin.syncSchedule.addTime')}
              </Button>
            )}
          </div>
          {invalid && (
            <p role="alert" className="text-[13px] text-destructive">
              {t('admin.syncSchedule.invalid')}
            </p>
          )}
          <p className="text-[13px] leading-5 text-pretty text-muted-foreground">{t('admin.syncSchedule.snapshotsNote')}</p>
          <p className="text-[13px] leading-5 text-pretty text-muted-foreground">{t('admin.syncSchedule.quotaNote')}</p>
        </div>
      </SettingsCard>
    </form>
  )
}
